"""Song downloads: a note holding a YouTube Music or Spotify track link gets a
"Download" button, and the song is attached as MP3 or M4A.

Kept apart from app.py on purpose, so the feature can be switched off (empty
MUSIC_USERS; the default "@everyone" means every signed-in person, guests
included, and "@members" only full members) or removed without touching anything else. It only adds rows to
idea_media and files under uploads/<user>/, the same as an ordinary upload,
plus its own music_jobs table.

Tracks are named by a key: "yt:<video id>" or "sp:<spotify track id>".

MP3 is the default. M4A can keep the original AAC stream when YouTube offers it.
Spotify links are matched to YouTube Music with spotDL, keeping Spotify's title,
artist and cover.
"""
import hashlib
import os
import re
import shutil
import sqlite3
import subprocess
import tempfile
import json
import threading
import time
import uuid
import zipfile
from contextlib import closing
from datetime import datetime, timezone
from urllib.parse import quote

from flask import Blueprint, Response, jsonify, request, send_file
from werkzeug.utils import safe_join

from locks import file_lock
import music_playlists
from operations import count_youtube_download

bp = Blueprint('music', __name__)

# YouTube (www, m, music, youtu.be) video links and Spotify track links, hosts
# matched exactly. A YouTube link keeps its usual preview card as well.
_LINK = re.compile(
    r'https://(?:(?:(?:www|m|music)\.)?youtube\.com/watch\?(?P<query>[^\s<>"]*)'
    r'|youtu\.be/(?P<short>[A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])'
    r'|open\.spotify\.com/(?:intl-[a-z-]+/)?track/(?P<sp>[A-Za-z0-9]{22})(?![A-Za-z0-9]))',
    re.IGNORECASE)
_VIDEO_ID = re.compile(r'(?:^|&)v=([A-Za-z0-9_-]{11})(?=&|$|#)')

TMP_DIR = os.path.join('uploads', '.music-tmp')
# Cover art, copied to the server when a song is downloaded, so the app never
# makes the phone fetch it from Google or Spotify. Served through
# /music/cover/<song filename> with the same access rule as the song itself.
COVER_DIR = os.path.join('uploads', '.covers')
PLAYLIST_ARTWORK_DIR = os.path.join(COVER_DIR, '.playlists')
_COVER_MAX_BYTES = 5 * 1024 * 1024
_FRIENDLY_ERROR = "Couldn't download this song. Try again in a bit."

# A download that has said nothing for this long belongs to a worker that died
# (restart, crash), so it may be started again.
STALE_SECONDS = 180
BATCH_STALE_SECONDS = 600
_PROGRESS_STEP = 0.04  # write progress to the database at most every 4%
MAX_BYTES = 500 * 1024 * 1024  # same as the upload limit; bigger songs are skipped
_TOO_LARGE_ERROR = "This one's over 500 MB, so it was skipped."
DAILY_LIMIT = 30  # downloads per person per Vancouver day; failed downloads don't count
FORMATS = ('mp3', 'm4a')
DEFAULT_FORMAT = FORMATS[0]
_LEGACY_M4A = re.compile(r'\.(?:yt-[A-Za-z0-9_-]{11}|sp-[A-Za-z0-9]{22})\.m4a$')
_SAVED_SONG = re.compile(r'\.(yt|sp)-([A-Za-z0-9_-]+)\.(mp3|m4a)$')


def track_keys(text: str) -> list:
    """Keys of the song links in a note, in order, no repeats."""
    out = []
    for m in _LINK.finditer(text or ''):
        if m.group('sp'):
            key = f"sp:{m.group('sp')}"
        elif m.group('short'):
            key = f"yt:{m.group('short')}"
        else:
            vid = _VIDEO_ID.search(m.group('query'))
            key = f'yt:{vid.group(1)}' if vid else None
        if key and key not in out:
            out.append(key)
    return out


def _allowed(user_id: int, username: str) -> bool:
    """MUSIC_USERS lists who may download: usernames, "@members" for every full
    member (anyone not an open-signup guest), or "@everyone" (the default) for
    guests too. Everyone gets the same DAILY_LIMIT. Empty switches the feature off."""
    users = {u.strip().lower() for u in os.environ.get('MUSIC_USERS', '@everyone').split(',') if u.strip()}
    if '@everyone' in users or username in users:
        return True
    if '@members' in users:
        import app as A
        return not A._is_guest(user_id)
    return False


def _suffix(key: str, output_format: str) -> str:
    source, ident = key.split(':', 1)
    return f'.{source}-{ident}.{output_format}'


def _job_track(key: str, output_format: str) -> str:
    # Keep earlier M4A jobs addressable by their original primary key.
    return key if output_format == 'm4a' else f'{key}.{output_format}'


def _attachment_lock(idea_id, key):
    return file_lock(f'music-attachment-{idea_id}-{key.replace(":", "-")}')


# --- downloading ---

class TooLarge(Exception):
    """The audio would be over MAX_BYTES."""


def _download_audio(video_id, folder, progress, output_format=DEFAULT_FORMAT):
    """Download and encode a YouTube video's audio. Returns yt-dlp's info dict.
    Raises TooLarge when the audio is over MAX_BYTES."""
    import yt_dlp

    def hook(d):
        total = d.get('total_bytes') or d.get('total_bytes_estimate')
        received = d.get('downloaded_bytes') or 0
        if (total and total > MAX_BYTES) or received > MAX_BYTES:
            raise TooLarge()  # size only known once the download started
        if d.get('status') == 'downloading':
            progress(min(received / total, 1.0) if total else None)
        elif d.get('status') == 'finished':
            progress(phase='finishing')

    opts = {
        'format': 'bestaudio[ext=m4a]/bestaudio',
        'outtmpl': os.path.join(folder, 'track.%(ext)s'),
        'noplaylist': True,
        'quiet': True,
        'no_warnings': True,
        'noprogress': True,
        'progress_hooks': [hook],
        'concurrent_fragment_downloads': 8,
        'retries': 3,
        'socket_timeout': 20,
        # Known sizes over the cap are not downloaded at all.
        'max_filesize': MAX_BYTES,
        # Persists between downloads: YouTube's player code is fetched once,
        # not before every song.
        'cachedir': os.path.join(TMP_DIR, 'cache'),
        # Already M4A: left untouched. Anything else becomes AAC.
        'postprocessors': [{'key': 'FFmpegExtractAudio', 'preferredcodec': output_format}],
    }
    if output_format == 'mp3':
        opts['postprocessors'][0]['preferredquality'] = '192'
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            # Same audio streams as music.youtube.com, and works for every video.
            info = ydl.extract_info(f'https://www.youtube.com/watch?v={video_id}', download=True)
    except Exception as e:
        # yt-dlp wraps errors raised in a progress hook.
        if isinstance(e, TooLarge) or isinstance(getattr(e, 'exc_info', [None, None])[1], TooLarge):
            raise TooLarge() from e
        raise
    path = os.path.join(folder, f'track.{output_format}')
    if not os.path.isfile(path):
        size = (info or {}).get('filesize') or (info or {}).get('filesize_approx') or 0
        if size > MAX_BYTES:
            raise TooLarge()  # yt-dlp skipped it because of max_filesize
        raise RuntimeError(f'no {output_format} produced')
    return info


_spotdl = None
_spotdl_lock = threading.Lock()


def _spotdl_instance():
    global _spotdl
    from spotdl import Spotdl
    from spotdl.utils.config import DEFAULT_CONFIG

    if _spotdl is None:
        _spotdl = Spotdl(
            client_id=DEFAULT_CONFIG['client_id'],
            client_secret=DEFAULT_CONFIG['client_secret'],
            downloader_settings={'audio_providers': ['youtube-music'], 'simple_tui': True,
                                 'log_level': 'ERROR'},
        )
    return _spotdl


def _spotify_client():
    from spotdl.utils.spotify import SpotifyClient

    with _spotdl_lock:
        _spotdl_instance()
        return SpotifyClient()


def _spotify_match(track_id):
    """(YouTube Music video id, title, artist, cover url) for a Spotify track."""
    from spotdl.types.song import Song

    with _spotdl_lock:
        spotdl = _spotdl_instance()
        song = Song.from_url(f'https://open.spotify.com/track/{track_id}')
        url = spotdl.downloader.search(song)
    vid = _VIDEO_ID.search(url.split('?', 1)[-1]) if url else None
    if not vid:
        raise RuntimeError('no YouTube Music match')
    return vid.group(1), song.name, song.artist, song.cover_url


def _fetch(key, folder, progress, output_format):
    """Download one track into `folder`. Returns {'path', 'title', 'artist', 'artwork'}."""
    source, ident = key.split(':', 1)
    if source == 'sp':
        video_id, title, artist, artwork = _spotify_match(ident)
        _download_audio(video_id, folder, progress, output_format)
    else:
        info = _download_audio(ident, folder, progress, output_format)
        title = info.get('track') or info.get('title') or ident
        artist = info.get('artist') or info.get('creator') or info.get('uploader') or info.get('channel') or ''
        artist = re.sub(r'\s*-\s*Topic$', '', artist.split(',')[0]).strip()
        artwork = f'https://i.ytimg.com/vi/{ident}/hqdefault.jpg'
    return {'path': os.path.join(folder, f'track.{output_format}'), 'title': title, 'artist': artist or '',
            'artwork': artwork}


# --- cover art and its colours ---

def _cover_candidates(key, artwork):
    source, ident = key.split(':', 1)
    if source == 'yt':
        # Largest first: maxres (1280x720) is missing on some videos, and the
        # 4:3 ones are letterboxed, so hq (480x360) leaves only a ~270px square,
        # visibly soft on a 3x phone; sd (640x480) still gives 360px.
        return [f'https://i.ytimg.com/vi/{ident}/{name}.jpg' for name in ('maxresdefault', 'sddefault', 'hqdefault')]
    return [artwork] if artwork else []


def _download_image(url):
    """Bytes of an image from one of the known cover hosts, or None."""
    import urllib.request
    if not music_playlists.safe_artwork(url):
        return None

    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *a, **k):
            return None  # never follow a cover link anywhere else

    opener = urllib.request.build_opener(NoRedirect)
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
    try:
        with opener.open(req, timeout=10) as res:
            if res.status != 200:
                return None
            data = res.read(_COVER_MAX_BYTES + 1)
    except Exception:
        return None
    return data if 0 < len(data) <= _COVER_MAX_BYTES else None


def _square_cover(data):
    """A clean 600 px square JPEG (no metadata) and its main colours."""
    import io
    from PIL import Image, ImageOps

    with Image.open(io.BytesIO(data)) as im:
        im = ImageOps.exif_transpose(im).convert('RGB')
    # Drop the black bars YouTube puts around 16:9 frames in 4:3 thumbnails.
    mask = im.convert('L').point(lambda v: 255 if v > 18 else 0)
    box = mask.getbbox()
    if box and (box[2] - box[0]) * (box[3] - box[1]) > 0.3 * im.width * im.height:
        im = im.crop(box)
    side = min(im.size)
    left, top = (im.width - side) // 2, (im.height - side) // 2
    im = im.crop((left, top, left + side, top + side)).resize((600, 600), Image.LANCZOS)
    out = io.BytesIO()
    im.save(out, 'JPEG', quality=88, optimize=True)
    return out.getvalue(), _palette(im)


def _palette(im, n=4):
    """Up to n distinct hex colours, most used first, preferring ones that are
    neither near black nor near white (they make a dull background)."""
    import colorsys

    small = im.resize((64, 64)).quantize(colors=12)
    pal = small.getpalette()
    counted = sorted(small.getcolors(), reverse=True)
    picked, dull = [], []
    for _count, idx in counted:
        r, g, b = pal[idx * 3: idx * 3 + 3]
        _h, light, sat = colorsys.rgb_to_hls(r / 255, g / 255, b / 255)
        too_close = any(abs(r - pr) + abs(g - pg) + abs(b - pb) < 60 for pr, pg, pb in picked + dull)
        if too_close:
            continue
        (dull if light < 0.1 or light > 0.92 or sat < 0.08 else picked).append((r, g, b))
    colours = (picked + dull)[:n]
    return ['#%02x%02x%02x' % c for c in colours]


def _fetch_cover(key, artwork):
    """(jpeg bytes, palette) for a song, or (None, None) if there is no usable cover."""
    for url in _cover_candidates(key, artwork):
        data = _download_image(url)
        if not data:
            continue
        try:
            return _square_cover(data)
        except Exception:
            continue
    return None, None


def _cover_path(song_filename):
    return os.path.join(COVER_DIR, song_filename + '.jpg')


def _write_cover(song_filename, jpeg):
    path = _cover_path(song_filename)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f'{path}.{uuid.uuid4().hex}.tmp'
    with open(tmp, 'wb') as f:
        f.write(jpeg)
    os.replace(tmp, path)


_backfilling = set()
_backfill_lock = threading.Lock()


def _backfill_cover(idea_id, key, output_format, song_filename, artwork):
    """Songs downloaded before covers were kept: fetch theirs once, in the background."""
    with _backfill_lock:
        if song_filename in _backfilling:
            return
        _backfilling.add(song_filename)

    def work():
        try:
            jpeg, palette = _fetch_cover(key, artwork)
            if jpeg:
                import app as A
                with _attachment_lock(idea_id, key):
                    conn = A.get_conn()
                    try:
                        saved = _ready(conn, idea_id, key, output_format)
                    finally:
                        conn.close()
                    if saved and saved[0] == song_filename:
                        _write_cover(song_filename, jpeg)
                        _set_job(idea_id, _job_track(key, output_format), palette=json.dumps(palette))
        except Exception:
            import app as A
            A.app.logger.exception('cover backfill failed for %s', key)
        finally:
            with _backfill_lock:
                _backfilling.discard(song_filename)

    threading.Thread(target=work, daemon=True).start()


# --- job state (SQLite, so every worker process and a restart see it) ---

def _schema(conn):
    conn.execute('''
        CREATE TABLE IF NOT EXISTS music_jobs (
            idea_id INTEGER NOT NULL,
            track TEXT NOT NULL,
            status TEXT NOT NULL,
            progress REAL NOT NULL DEFAULT 0,
            error TEXT,
            title TEXT,
            artist TEXT,
            artwork TEXT,
            user_id INTEGER,
            day TEXT,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (idea_id, track)
        )''')
    # Columns added after the table first shipped. Tables made by an older
    # version get them here.
    cols = {r[1] for r in conn.execute('PRAGMA table_info(music_jobs)')}
    for name, decl in (('user_id', 'INTEGER'), ('day', 'TEXT'), ('phase', 'TEXT'), ('batch_id', 'INTEGER'),
                       ('palette', 'TEXT')):  # palette: JSON list of hex colours
        if name not in cols:
            try:
                conn.execute(f'ALTER TABLE music_jobs ADD COLUMN {name} {decl}')
            except sqlite3.OperationalError:
                pass  # another worker added it first
    music_playlists.ensure_schema(conn)
    conn.execute('CREATE INDEX IF NOT EXISTS idx_music_jobs_batch ON music_jobs(batch_id)')
    conn.execute('''
        CREATE TABLE IF NOT EXISTS music_playlist_batches (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            idea_id INTEGER NOT NULL,
            playlist TEXT NOT NULL,
            total INTEGER NOT NULL,
            saved INTEGER NOT NULL DEFAULT 0,
            failed INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
    ''')
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE name = 'music_quota_usage'").fetchone():
        with conn:
            conn.execute('BEGIN IMMEDIATE')
            conn.execute('''
                CREATE TABLE IF NOT EXISTS music_quota_usage (
                    user_id INTEGER NOT NULL, day TEXT NOT NULL, completed INTEGER NOT NULL,
                    PRIMARY KEY (user_id, day)
                )
            ''')
            conn.execute('''
                INSERT OR IGNORE INTO music_quota_usage
                SELECT user_id, day, COUNT(*) FROM music_jobs
                WHERE user_id IS NOT NULL AND day IS NOT NULL AND status = 'done'
                GROUP BY user_id, day
            ''')


def _now_utc():
    return datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S')


def _set_job(idea_id, key, *, batch_id=None, **fields):
    import app as A
    conn = A.get_conn()
    try:
        sets = ', '.join(f'{k} = ?' for k in fields)
        guard = " AND batch_id = ? AND status = 'downloading'" if batch_id is not None else ""
        args = (batch_id,) if batch_id is not None else ()
        result = conn.execute(f'UPDATE music_jobs SET {sets}, updated_at = ? WHERE idea_id = ? AND track = ?{guard}',
                              (*fields.values(), _now_utc(), idea_id, key, *args))
        if args and result.rowcount:
            conn.execute('UPDATE music_playlist_batches SET updated_at = ? WHERE id = ?', (_now_utc(), batch_id))
        conn.commit()
    finally:
        conn.close()


def _today():
    import app as A
    return datetime.now(A.VANCOUVER_TZ).strftime('%Y-%m-%d')


def _used_today(conn, user_id, day=None) -> int:
    day = day or _today()
    return conn.execute(
        "SELECT COALESCE((SELECT completed FROM music_quota_usage WHERE user_id = ? AND day = ?), 0)"
        " + (SELECT COUNT(*) FROM music_jobs WHERE user_id = ? AND day = ? AND status IN ('queued', 'downloading'))",
        (user_id, day, user_id, day)).fetchone()[0]


def _retire_batches(conn, user_id):
    expired = (user_id, f'-{BATCH_STALE_SECONDS} seconds')
    conn.execute(
        "UPDATE music_jobs SET status = 'error', error = 'Playlist download interrupted. Try again.' "
        "WHERE status IN ('queued', 'downloading') AND batch_id IN ("
        "SELECT id FROM music_playlist_batches WHERE user_id = ? AND status = 'running' "
        "AND updated_at < datetime('now', ?))", expired,
    )
    conn.execute(
        "UPDATE music_playlist_batches SET status = 'interrupted', "
        "saved = (SELECT COUNT(*) FROM music_jobs WHERE batch_id = music_playlist_batches.id AND status = 'done'), "
        "failed = (SELECT COUNT(*) FROM music_jobs WHERE batch_id = music_playlist_batches.id AND status = 'error') "
        "WHERE user_id = ? AND status = 'running' "
        "AND updated_at < datetime('now', ?)", expired,
    )


def _busy(conn, idea_id, key):
    return conn.execute(
        "SELECT 1 FROM music_jobs WHERE idea_id = ? AND track IN (?, ?) AND "
        "(batch_id IN (SELECT id FROM music_playlist_batches WHERE status = 'running') OR "
        "(status = 'downloading' AND updated_at >= datetime('now', ?)))",
        (idea_id, *(_job_track(key, fmt) for fmt in FORMATS), f'-{STALE_SECONDS} seconds'),
    ).fetchone() is not None


def _reserve_track(conn, idea_id, key, user_id, output_format, batch_id=None, day=None):
    conn.execute('''
        INSERT INTO music_jobs (idea_id, track, status, phase, progress, error, user_id, day, updated_at, batch_id)
        VALUES (?, ?, ?, 'finding', 0, NULL, ?, ?, ?, ?)
        ON CONFLICT (idea_id, track) DO UPDATE
        SET status = excluded.status, phase = 'finding', progress = 0, error = NULL, user_id = excluded.user_id,
            day = excluded.day, updated_at = excluded.updated_at, batch_id = excluded.batch_id
    ''', (idea_id, _job_track(key, output_format), 'queued' if batch_id is not None else 'downloading',
          user_id, day or _today(), _now_utc(), batch_id))


def _batch_details(conn, idea_id, playlist):
    batch = conn.execute(
        "SELECT id, total, status, saved, failed FROM music_playlist_batches "
        "WHERE idea_id = ? AND playlist = ? ORDER BY id DESC LIMIT 1", (idea_id, playlist),
    ).fetchone()
    if batch is None:
        return None
    batch_id, total, status, saved, failed = batch
    progress = 0
    if status == 'running':
        saved, failed, progress = conn.execute(
            "SELECT COUNT(*) FILTER (WHERE status = 'done'), COUNT(*) FILTER (WHERE status = 'error'), "
            "COALESCE(SUM(progress) FILTER (WHERE status = 'downloading'), 0) "
            "FROM music_jobs WHERE batch_id = ?", (batch_id,),
        ).fetchone()
    return {'status': status, 'total': total, 'saved': saved, 'failed': failed,
            'progress': min(1, (saved + failed + progress) / total)}


def _queue_playlist(conn, idea_id, playlist_key, playlist, user_id):
    with conn:
        conn.execute('BEGIN IMMEDIATE')
        _retire_batches(conn, user_id)
        active = conn.execute(
            "SELECT idea_id, playlist FROM music_playlist_batches WHERE user_id = ? AND status = 'running'",
            (user_id,),
        ).fetchone()
        if active:
            return ('running' if tuple(active) == (idea_id, playlist_key) else 'busy'), None
        saved = _saved_songs(conn, idea_id)
        keys = [entry['key'] for entry in playlist['entries'] if entry['key'] not in saved]
        if not keys:
            return 'ready', None
        day = _today()
        if len(keys) > max(DAILY_LIMIT - _used_today(conn, user_id, day), 0):
            return 'limit', None
        if any(_busy(conn, idea_id, key) for key in keys):
            return 'busy', None
        inserted = conn.execute(
            "INSERT INTO music_playlist_batches (user_id, idea_id, playlist, total, status, updated_at) "
            "VALUES (?, ?, ?, ?, 'running', ?)", (user_id, idea_id, playlist_key, len(keys), _now_utc()),
        )
        batch_id = inserted.lastrowid
        for key in keys:
            _reserve_track(conn, idea_id, key, user_id, DEFAULT_FORMAT, batch_id=batch_id, day=day)
        return 'queued', (batch_id, keys)


def _run_playlist(idea_id, user_id, username, batch_id, keys):
    import app as A
    from contextlib import closing

    try:
        for key in keys:
            with closing(A.get_conn()) as conn, conn:
                active = conn.execute(
                    "UPDATE music_playlist_batches SET updated_at = ? WHERE id = ? AND status = 'running'",
                    (_now_utc(), batch_id),
                )
                if active.rowcount == 0:
                    return
                conn.execute(
                    "UPDATE music_jobs SET status = 'downloading', updated_at = ? "
                    "WHERE idea_id = ? AND track = ? AND batch_id = ? AND status = 'queued'",
                    (_now_utc(), idea_id, _job_track(key, DEFAULT_FORMAT), batch_id),
                )
            _run(idea_id, user_id, username, key, DEFAULT_FORMAT, batch_id)
    finally:
        with closing(A.get_conn()) as conn, conn:
            conn.execute(
                "UPDATE music_jobs SET status = 'error', error = 'Playlist download interrupted. Try again.' "
                "WHERE batch_id = ? AND status IN ('queued', 'downloading')", (batch_id,),
            )
            conn.execute(
                "UPDATE music_playlist_batches SET status = 'done', "
                "saved = (SELECT COUNT(*) FROM music_jobs WHERE batch_id = ? AND status = 'done'), "
                "failed = (SELECT COUNT(*) FROM music_jobs WHERE batch_id = ? AND status = 'error') "
                "WHERE id = ? AND status = 'running'", (batch_id, batch_id, batch_id),
            )


def _claim(conn, idea_id, key, user_id, output_format) -> str:
    """Check for an existing attachment or active job, then claim under the quota."""
    _schema(conn)
    conn.execute('BEGIN IMMEDIATE')
    try:
        if any(_ready(conn, idea_id, key, fmt) for fmt in FORMATS):
            conn.rollback()
            return 'ready'
        _retire_batches(conn, user_id)
        if _busy(conn, idea_id, key):
            conn.commit()
            return 'busy'
        if _used_today(conn, user_id) >= DAILY_LIMIT:
            conn.commit()
            return 'limit'
        _reserve_track(conn, idea_id, key, user_id, output_format)
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    return 'claimed'


def _ready(conn, idea_id, key, output_format):
    suffix = _suffix(key, output_format)
    return conn.execute(
        "SELECT filename, original_name FROM idea_media "
        "WHERE idea_id = ? AND media_type = 'audio' AND substr(filename, ?) = ? LIMIT 1",
        (idea_id, -len(suffix), suffix),
    ).fetchone()


def _saved_songs(conn, idea_id):
    files = {}
    for filename, in conn.execute(
        "SELECT filename FROM idea_media WHERE idea_id = ? AND media_type = 'audio' ORDER BY id", (idea_id,),
    ):
        match = _SAVED_SONG.search(filename)
        if match:
            source, ident, fmt = match.groups()
            key = f'{source}:{ident}'
            if key not in files or fmt == 'mp3':
                files[key] = filename
    return files


def _run(idea_id, user_id, username, key, output_format, batch_id=None):
    """Download for `user_id` (whose daily quota it uses). The file is stored with
    the note's owner, who may be someone else when it came from the feed."""
    import app as A
    job = _job_track(key, output_format)
    folder = os.path.join(TMP_DIR, uuid.uuid4().hex)
    os.makedirs(folder, exist_ok=True)
    last = 0.0
    stage = 'finding'
    last_update = time.monotonic()

    def progress(p=None, *, phase='transferring'):
        nonlocal last, stage, last_update
        if stage == 'finishing' and phase != 'finishing':
            return
        now = time.monotonic()
        value = last if p is None else max(last, min(p, 0.99))
        if phase != stage or value - last >= _PROGRESS_STEP or now - last_update >= 10:
            last, stage, last_update = value, phase, now
            _set_job(idea_id, job, batch_id=batch_id, phase=phase, progress=round(value, 3))

    try:
        got = _fetch(key, folder, progress, output_format)
        progress(phase='finishing')
        label = f"{got['artist']} - {got['title']}" if got['artist'] else got['title']
        stem = A.sanitize_filename(label.replace('/', '_').replace('\\', '_'))[:120].rstrip('._') or 'song'
        with closing(A.get_conn()) as conn:
            owner = conn.execute('SELECT u.username FROM ideas i JOIN users u ON u.id = i.user_id WHERE i.id = ?',
                                 (idea_id,)).fetchone()
        owner_name = owner[0] if owner else username
        stored = f'{owner_name}/{idea_id}_{stem}{_suffix(key, output_format)}'
        dest = os.path.join('uploads', stored)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        size = os.path.getsize(got['path'])
        if size > MAX_BYTES:
            raise TooLarge()
        try:
            cover, palette = _fetch_cover(key, got['artwork'])
        except Exception:
            cover, palette = None, None

        with _attachment_lock(idea_id, key):
            conn = A.get_conn()
            try:
                # Checked in the same transaction as the insert: a note deleted while
                # the song downloaded gets nothing attached and leaves no file behind.
                conn.execute('BEGIN IMMEDIATE')
                reservation = conn.execute(
                    "SELECT day FROM music_jobs WHERE idea_id = ? AND track = ? "
                    "AND batch_id IS ? AND status = 'downloading'", (idea_id, job, batch_id),
                ).fetchone()
                if reservation is None:
                    return
                row = conn.execute('SELECT media_type FROM ideas WHERE id = ?', (idea_id,)).fetchone()
                if row is None:
                    conn.rollback()
                    _set_job(idea_id, job, batch_id=batch_id, status='error', progress=0, error='This note was deleted.')
                    return
                if any(_ready(conn, idea_id, key, fmt) for fmt in FORMATS):
                    conn.rollback()
                else:
                    os.replace(got['path'], dest)
                    if cover:
                        _write_cover(stored, cover)
                    now = datetime.now(A.VANCOUVER_TZ).strftime('%Y-%m-%d %H:%M:%S')
                    conn.execute(
                        'INSERT INTO idea_media (idea_id, filename, original_name, media_type, file_size, created_at) '
                        'VALUES (?, ?, ?, ?, ?, ?)', (idea_id, stored, f'{label}.{output_format}', 'audio', size, now))
                    current = row[0] or 'text'
                    new_type = 'audio' if current in ('text', 'audio') else 'mixed'
                    conn.execute('UPDATE ideas SET media_type = ?, has_media = 1 WHERE id = ?', (new_type, idea_id))
                    # Same transaction: the song never shows as ready without its title.
                    conn.execute(
                        "UPDATE music_jobs SET status = 'done', progress = 1, title = ?, artist = ?, artwork = ?, "
                        'palette = ?, updated_at = ? WHERE idea_id = ? AND track = ?',
                        (got['title'], got['artist'], got['artwork'], json.dumps(palette) if palette else None,
                         _now_utc(), idea_id, job))
                    conn.execute(
                        "INSERT INTO music_quota_usage VALUES (?, ?, 1) "
                        "ON CONFLICT(user_id, day) DO UPDATE SET completed = completed + 1",
                        (user_id, reservation[0]),
                    )
                    if key.startswith('yt:'):
                        count_youtube_download(conn, now[:10], size)
                    conn.commit()
            finally:
                conn.close()
        _set_job(idea_id, job, batch_id=batch_id, status='done', progress=1)
    except TooLarge:
        A.app.logger.info('music download skipped, over %d bytes: %s', MAX_BYTES, key)
        _set_job(idea_id, job, batch_id=batch_id, status='error', progress=0, error=_TOO_LARGE_ERROR)
    except Exception:
        A.app.logger.exception('music download failed for %s', key)
        _set_job(idea_id, job, batch_id=batch_id, status='error', progress=0, error=_FRIENDLY_ERROR)
    finally:
        shutil.rmtree(folder, ignore_errors=True)


# --- routes ---

def _note(idea_id, shared=False):
    """(user_id, username, content, is_owner) for the caller and a note, or an
    error response. The note must be the caller's own, or with `shared`, one on
    the feed of the caller's circle (members or guests), the same rule as for
    seeing its files. Songs downloaded from a shared post are attached to that
    post, so everyone who can see it can play them."""
    import app as A
    user_id = A.get_user_id()
    if user_id is None:
        return None, (jsonify({'error': 'Unauthorized'}), 401)
    conn = A.get_conn()
    try:
        row = conn.execute(
            'SELECT u.username, i.content, i.user_id FROM users u, ideas i WHERE u.id = ? AND i.id = ?',
            (user_id, idea_id)).fetchone()
        visible = row is not None and (row[2] == user_id or (shared and conn.execute(
            f"SELECT 1 FROM shared_feed WHERE idea_id = ? AND {A._guest_sql('?')} = {A._guest_sql('?')}",
            (idea_id, row[2], user_id)).fetchone() is not None))
    finally:
        conn.close()
    if not visible:
        return None, (jsonify({'error': 'Idea not found.'}), 404)
    return (user_id, row[0], row[1] or '', row[2] == user_id), None


def _track(conn, idea_id, key, output_format):
    row = conn.execute(
        "SELECT status, progress, error, title, artist, artwork, updated_at < datetime('now', ?), palette, phase "
        "FROM music_jobs WHERE idea_id = ? AND track = ?",
        (f'-{STALE_SECONDS} seconds', idea_id, _job_track(key, output_format))).fetchone()
    track = {'key': key, 'source': key.split(':', 1)[0], 'format': output_format}
    done = _ready(conn, idea_id, key, output_format)
    if done:
        has_cover = os.path.isfile(_cover_path(done[0]))
        if not has_cover and row:
            _backfill_cover(idea_id, key, output_format, done[0], row[5])
        palette = None
        if row and row[7]:
            try:
                palette = json.loads(row[7])
            except ValueError:
                pass
        import covers
        palette = covers.custom_palette(done[0]) or palette  # a cover the owner picked
        # Only ever the server's own copy: a remote cover URL would tell Google
        # or Spotify who is looking at which song.
        track.update(status='ready', progress=1, url=f'/api/flask/uploads/{done[0]}',
                     name=done[1], title=row[3] if row else None, artist=row[4] if row else None,
                     artwork=cover_url(done[0]) if has_cover else None, palette=palette)
    elif row is None or row[0] == 'done' or (row[0] == 'downloading' and row[6]):
        track.update(status='idle', progress=0)
    else:
        track.update(status=row[0], progress=row[1])
        if row[0] == 'downloading':
            track['phase'] = row[8] or ('transferring' if row[1] > 0 else 'finding')
        if row[2]:
            track['error'] = row[2]
    return track


def cover_url(song_filename):
    """The cover's address, new whenever it changes (covers.py)."""
    import covers
    return covers.url(song_filename)


@bp.route('/music/cover/<path:filename>', methods=['GET'])
def music_cover(filename):
    """A song's cover, to whoever may play the song (its owner, or the circle it
    was shared with)."""
    import app as A
    from flask import send_from_directory
    if not A._can_view_upload(filename) or not os.path.isfile(_cover_path(filename)):
        return jsonify({'error': 'Not found'}), 404
    res = send_from_directory(COVER_DIR, filename + '.jpg', mimetype='image/jpeg', max_age=86400)
    res.headers['X-Content-Type-Options'] = 'nosniff'
    return res


@bp.route('/music/export/mp3/<path:filename>', methods=['GET'])
def export_mp3(filename):
    """Save a legacy song as MP3 without adding another attachment."""
    import app as A

    path = safe_join('uploads', filename)
    if not path or not _LEGACY_M4A.search(filename) or not A._can_view_upload(filename):
        return jsonify({'error': 'Not found'}), 404
    if not os.path.isfile(path):
        return jsonify({'error': 'Not found'}), 404

    output = tempfile.TemporaryFile()
    try:
        size = _encode_mp3(path, output)
        response = send_file(output, mimetype='audio/mpeg', as_attachment=True,
                             download_name=os.path.basename(filename)[:-4] + '.mp3')
        response.content_length = size
        response.headers['Cache-Control'] = 'private, no-store'
        response.headers['X-Content-Type-Options'] = 'nosniff'
        return response
    except TooLarge:
        output.close()
        return jsonify({'error': _TOO_LARGE_ERROR}), 413
    except (OSError, subprocess.SubprocessError):
        output.close()
        return jsonify({'error': "Couldn't make an MP3 copy. Try again in a bit."}), 502


def _encode_mp3(path, output):
    subprocess.run(
        ['ffmpeg', '-nostdin', '-loglevel', 'error', '-i', path, '-vn', '-threads', '1',
         '-c:a', 'libmp3lame', '-b:a', '192k', '-f', 'mp3', 'pipe:1'],
        stdout=output, stderr=subprocess.DEVNULL, check=True, timeout=90,
    )
    size = output.tell()
    if size > MAX_BYTES:
        raise TooLarge()
    output.seek(0)
    return size


@bp.route('/ideas/<int:idea_id>/music', methods=['DELETE'])
def music_remove(idea_id):
    import app as A
    note, err = _note(idea_id)
    if err:
        return err
    user_id, _, _, _ = note
    body = request.get_json(silent=True)
    key = body.get('key') if isinstance(body, dict) else None
    if not isinstance(key, str) or not re.fullmatch(r'(yt:[A-Za-z0-9_-]{11}|sp:[A-Za-z0-9]{22})', key):
        return jsonify({'error': 'Choose a downloaded song.'}), 400

    suffixes = [_suffix(key, fmt) for fmt in FORMATS]
    with _attachment_lock(idea_id, key):
        conn = A.get_conn()
        try:
            conn.execute('BEGIN IMMEDIATE')
            rows = conn.execute(
                "DELETE FROM idea_media WHERE idea_id = ? AND media_type = 'audio' "
                "AND substr(filename, ?) IN (?, ?) RETURNING filename",
                (idea_id, -len(suffixes[0]), *suffixes),
            ).fetchall()
            kinds = [row[0] for row in conn.execute(
                'SELECT DISTINCT media_type FROM idea_media WHERE idea_id = ?', (idea_id,)
            )]
            media_type = kinds[0] if len(kinds) == 1 else 'mixed' if kinds else 'text'
            if rows:
                conn.execute(
                    'UPDATE ideas SET media_type = ?, has_media = ? WHERE id = ? AND user_id = ?',
                    (media_type, int(bool(kinds)), idea_id, user_id),
                )
            filenames = {row[0] for row in rows}
            unreferenced = [name for name in filenames if not conn.execute(
                'SELECT 1 FROM idea_media WHERE filename = ? LIMIT 1', (name,)
            ).fetchone()]
            conn.commit()
        finally:
            conn.close()
        import covers
        for name in unreferenced:
            covers.remove_all(name)
            for root, relative in [('uploads', name)]:
                path = safe_join(root, relative)
                if not path:
                    continue
                try:
                    os.remove(path)
                except FileNotFoundError:
                    pass
                except OSError:
                    A.app.logger.warning('Could not unlink a removed music attachment', exc_info=True)
    return jsonify({'urls': [f'/api/flask/uploads/{name}' for name in filenames],
                    'media_type': media_type, 'has_media': bool(kinds)})


@bp.route('/ideas/<int:idea_id>/music', methods=['GET'])
def music_status(idea_id):
    import app as A
    note, err = _note(idea_id, shared=True)
    if err:
        return err
    user_id, username, content, is_owner = note
    if not _allowed(user_id, username):
        return jsonify({'enabled': False, 'tracks': [], 'can_remove': is_owner}), 200
    conn = A.get_conn()
    try:
        _schema(conn)
        if conn.execute(
            "SELECT 1 FROM music_playlist_batches WHERE user_id = ? AND status = 'running' "
            "AND updated_at < datetime('now', ?)", (user_id, f'-{BATCH_STALE_SECONDS} seconds'),
        ).fetchone():
            with conn:
                _retire_batches(conn, user_id)
        playlists = [music_playlists.describe_playlist(conn, key, idea_id) for key in music_playlists.playlist_keys(content)]
        keys = track_keys(content)
        if playlists:
            jobs = {row[0] for row in conn.execute('SELECT track FROM music_jobs WHERE idea_id = ?', (idea_id,))}
            saved_songs = _saved_songs(conn, idea_id)
            for playlist in playlists:
                playlist['batch'] = _batch_details(conn, idea_id, playlist['key'])
                entries = playlist['entries'] or []
                saved = [entry['key'] for entry in entries if entry['key'] in saved_songs]
                playlist['saved_count'] = len(saved)
                keys.extend(saved)
                keys.extend(entry['key'] for entry in entries if any(
                    _job_track(entry['key'], fmt) in jobs for fmt in FORMATS
                ))
        tracks = [_track(conn, idea_id, key, fmt) for key in dict.fromkeys(keys) for fmt in FORMATS]
        left = max(DAILY_LIMIT - _used_today(conn, user_id), 0)
    finally:
        conn.close()
    return jsonify({'enabled': True, 'tracks': tracks, 'playlists': playlists,
                    'left_today': left, 'daily_limit': DAILY_LIMIT, 'can_remove': is_owner}), 200


@bp.route('/ideas/<int:idea_id>/music/playlist', methods=['POST'])
def music_playlist(idea_id):
    import app as A
    note, err = _note(idea_id, shared=True)
    if err:
        return err
    user_id, username, content, is_owner = note
    if not _allowed(user_id, username):
        return jsonify({'error': 'Music downloads are not enabled for this account.'}), 403
    body = request.get_json(silent=True)
    key = body.get('key') if isinstance(body, dict) else None
    if key not in music_playlists.playlist_keys(content):
        return jsonify({'error': 'That playlist link is not in this note.'}), 400

    conn = A.get_conn()
    try:
        music_playlists.ensure_schema(conn)
        with file_lock(f'music-playlist-{key.replace(":", "-")}'):
            if music_playlists.cached_playlist(conn, key, fresh=True) is None:
                try:
                    playlist = music_playlists.load_playlist(key, _spotify_client)
                except Exception:
                    A.app.logger.warning('Could not load a %s playlist', key.split(':', 1)[0])
                    return jsonify({'error': "Couldn't load this playlist. Open it on its source site or try again."}), 502
                music_playlists.store_playlist(conn, key, playlist)
        return jsonify(music_playlists.describe_playlist(conn, key, idea_id)), 200
    finally:
        conn.close()


@bp.route('/ideas/<int:idea_id>/music/playlist-download', methods=['POST'])
def music_playlist_download(idea_id):
    import app as A
    note, err = _note(idea_id, shared=True)
    if err:
        return err
    user_id, username, content, is_owner = note
    if not _allowed(user_id, username):
        return jsonify({'error': 'Music downloads are not enabled for this account.'}), 403
    body = request.get_json(silent=True)
    key = body.get('key') if isinstance(body, dict) else None
    if key not in music_playlists.playlist_keys(content):
        return jsonify({'error': 'That playlist link is not in this note.'}), 400

    conn = A.get_conn()
    try:
        _schema(conn)
        playlist = music_playlists.cached_playlist(conn, key, fresh=True)
        if playlist is None:
            return jsonify({'error': 'Load the playlist tracks before downloading.'}), 409
        if playlist['truncated'] or playlist['entry_count'] > DAILY_LIMIT:
            return jsonify({'error': f'Download all is available for playlists with up to {DAILY_LIMIT} songs.'}), 422
        if not playlist['entries']:
            return jsonify({'error': 'No downloadable songs were found.'}), 422
        status, reservation = _queue_playlist(conn, idea_id, key, playlist, user_id)
    finally:
        conn.close()
    if status == 'limit':
        return jsonify({'error': "This playlist needs more downloads than you have left today."}), 429
    if status == 'busy':
        return jsonify({'error': 'Wait for the current playlist or song download to finish.'}), 409
    if reservation:
        batch_id, keys = reservation
        threading.Thread(target=_run_playlist, args=(idea_id, user_id, username, batch_id, keys), daemon=True).start()
    return jsonify({'status': status}), 200 if status == 'ready' else 202


@bp.route('/ideas/<int:idea_id>/music/playlist-artwork')
def music_playlist_artwork(idea_id):
    import app as A
    note, err = _note(idea_id, shared=True)
    key = request.args.get('playlist')
    if err or key not in music_playlists.playlist_keys(note[2]):
        return jsonify({'error': 'Not found'}), 404
    conn = A.get_conn()
    try:
        music_playlists.ensure_schema(conn)
        playlist = music_playlists.cached_playlist(conn, key)
    finally:
        conn.close()
    if playlist is None:
        return jsonify({'error': 'Not found'}), 404
    track = request.args.get('track')
    artwork = playlist.get('artwork')
    if track:
        artwork = next((entry.get('artwork') for entry in playlist['entries'] if entry['key'] == track), None)
    if not artwork:
        return jsonify({'error': 'Not found'}), 404

    filename = hashlib.sha256(artwork.encode()).hexdigest() + '.jpg'
    path = os.path.join(PLAYLIST_ARTWORK_DIR, filename)
    if not os.path.isfile(path):
        try:
            data = _download_image(artwork)
            if not data:
                return jsonify({'error': 'Not found'}), 404
            jpeg, _ = _square_cover(data)
            _write_cover('.playlists/' + filename[:-4], jpeg)
        except (OSError, ValueError):
            return jsonify({'error': 'Not found'}), 404
    response = send_file(os.path.abspath(path), mimetype='image/jpeg')
    response.headers['Cache-Control'] = 'private, no-store'
    response.headers['X-Content-Type-Options'] = 'nosniff'
    return response


class _ZipBuffer:
    """Unseekable output for zipfile. Drain it after each audio chunk."""
    def __init__(self):
        self.chunks = []
        self.offset = 0

    def write(self, data):
        self.chunks.append(data)
        self.offset += len(data)
        return len(data)

    def tell(self):
        return self.offset

    def flush(self):
        pass

    def drain(self):
        chunks, self.chunks = self.chunks, []
        return chunks


def _playlist_zip(files):
    sink = _ZipBuffer()
    with zipfile.ZipFile(sink, 'w', compression=zipfile.ZIP_STORED) as archive:
        for name, path in files:
            audio = open(path, 'rb') if path.lower().endswith('.mp3') else tempfile.TemporaryFile()
            with audio:
                if not path.lower().endswith('.mp3'):
                    _encode_mp3(path, audio)
                with archive.open(name, 'w', force_zip64=True) as member:
                    while chunk := audio.read(256 * 1024):
                        member.write(chunk)
                        yield from sink.drain()
                yield from sink.drain()
    yield from sink.drain()


@bp.route('/ideas/<int:idea_id>/music/playlist-zip')
def music_playlist_zip(idea_id):
    import app as A
    note, err = _note(idea_id, shared=True)
    if err:
        return err
    key = request.args.get('playlist')
    if key not in music_playlists.playlist_keys(note[2]):
        return jsonify({'error': 'That playlist link is not in this note.'}), 400
    conn = A.get_conn()
    try:
        music_playlists.ensure_schema(conn)
        playlist = music_playlists.cached_playlist(conn, key)
        saved = _saved_songs(conn, idea_id)
    finally:
        conn.close()
    if playlist is None or not playlist.get('entries') or 'entry_count' not in playlist:
        return jsonify({'error': 'Load the playlist first.'}), 409
    if playlist['truncated'] or playlist['entry_count'] > DAILY_LIMIT:
        return jsonify({'error': f'Save all is available for playlists with up to {DAILY_LIMIT} songs.'}), 422
    files = []
    for index, entry in enumerate(playlist['entries'], 1):
        filename = saved.get(entry['key'])
        path = safe_join('uploads', filename) if filename else None
        if not path or not os.path.isfile(path):
            return jsonify({'error': 'Download the remaining songs before saving the playlist.'}), 409
        name = A.sanitize_filename(entry['title'])[:100].strip('._') or 'Song'
        files.append((f'{index:02d} - {name}.mp3', path))
    title = A.sanitize_filename(playlist['title'])[:100].strip('._') or 'Playlist'
    return Response(_playlist_zip(files), mimetype='application/zip', headers={
        'Content-Disposition': f"attachment; filename=playlist.zip; filename*=UTF-8''{quote(title + '.zip', safe='')}",
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
    })


@bp.route('/ideas/<int:idea_id>/music', methods=['POST'])
def music_download(idea_id):
    import app as A
    note, err = _note(idea_id, shared=True)
    if err:
        return err
    user_id, username, content, is_owner = note
    if not _allowed(user_id, username):
        return jsonify({'error': 'Music downloads are not enabled for this account.'}), 403
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        return jsonify({'error': 'Invalid download request.'}), 400
    key = body.get('key')
    output_format = body.get('format', DEFAULT_FORMAT)
    if output_format not in FORMATS:
        return jsonify({'error': 'Choose MP3 or M4A.'}), 400
    if not isinstance(key, str):
        return jsonify({'error': 'Choose a song from this note.'}), 400

    conn = A.get_conn()
    try:
        if key not in track_keys(content):
            music_playlists.ensure_schema(conn)
            allowed = any(
                entry['key'] == key
                for playlist_key in music_playlists.playlist_keys(content)
                for entry in (music_playlists.cached_playlist(conn, playlist_key) or {}).get('entries', [])
            )
            if not allowed:
                return jsonify({'error': 'That song link is not in this note.'}), 400
        claimed = _claim(conn, idea_id, key, user_id, output_format)
    finally:
        conn.close()
    if claimed == 'limit':
        return jsonify({'error': f'That\'s {DAILY_LIMIT} songs today. More tomorrow.'}), 429
    if claimed == 'busy':
        return jsonify({'status': 'downloading'}), 202
    if claimed == 'ready':
        return jsonify({'status': 'ready'}), 200
    threading.Thread(target=_run, args=(idea_id, user_id, username, key, output_format), daemon=True).start()
    return jsonify({'status': 'downloading'}), 202
