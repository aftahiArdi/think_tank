"""Song downloads: a note holding a YouTube Music or Spotify track link gets a
"Download" button, and the song is attached as MP3 or M4A.

Kept apart from app.py on purpose, so the feature can be switched off (empty
MUSIC_USERS) or removed without touching anything else. It only adds rows to
idea_media and files under uploads/<user>/, the same as an ordinary upload,
plus its own music_jobs table.

Tracks are named by a key: "yt:<video id>" or "sp:<spotify track id>".

MP3 is the default. M4A can keep the original AAC stream when YouTube offers it.
Spotify links are matched to YouTube Music with spotDL, keeping Spotify's title,
artist and cover.
"""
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
from datetime import datetime, timezone

from flask import Blueprint, jsonify, request, send_file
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
_COVER_HOSTS = ('i.ytimg.com', 'i.scdn.co')
_COVER_MAX_BYTES = 5 * 1024 * 1024
_FRIENDLY_ERROR = "Couldn't download this song. Try again in a bit."

# A download that has said nothing for this long belongs to a worker that died
# (restart, crash), so it may be started again.
STALE_SECONDS = 180
_PROGRESS_STEP = 0.04  # write progress to the database at most every 4%
MAX_BYTES = 500 * 1024 * 1024  # same as the upload limit; bigger songs are skipped
_TOO_LARGE_ERROR = "This one's over 500 MB, so it was skipped."
DAILY_LIMIT = 30  # downloads per person per Vancouver day; failed downloads don't count
FORMATS = ('mp3', 'm4a')
DEFAULT_FORMAT = FORMATS[0]
_LEGACY_M4A = re.compile(r'\.(?:yt-[A-Za-z0-9_-]{11}|sp-[A-Za-z0-9]{22})\.m4a$')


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


def _allowed(username: str) -> bool:
    users = {u.strip().lower() for u in os.environ.get('MUSIC_USERS', '').split(',') if u.strip()}
    return username in users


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
    from urllib.parse import urlsplit

    parts = urlsplit(url or '')
    if parts.scheme != 'https' or parts.hostname not in _COVER_HOSTS:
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
    for name, decl in (('user_id', 'INTEGER'), ('day', 'TEXT'), ('phase', 'TEXT'),
                       ('palette', 'TEXT')):  # palette: JSON list of hex colours
        if name not in cols:
            try:
                conn.execute(f'ALTER TABLE music_jobs ADD COLUMN {name} {decl}')
            except sqlite3.OperationalError:
                pass  # another worker added it first
    music_playlists.ensure_schema(conn)


def _now_utc():
    return datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S')


def _set_job(idea_id, key, **fields):
    import app as A
    conn = A.get_conn()
    try:
        sets = ', '.join(f'{k} = ?' for k in fields)
        conn.execute(f'UPDATE music_jobs SET {sets}, updated_at = ? WHERE idea_id = ? AND track = ?',
                     (*fields.values(), _now_utc(), idea_id, key))
        conn.commit()
    finally:
        conn.close()


def _today():
    import app as A
    return datetime.now(A.VANCOUVER_TZ).strftime('%Y-%m-%d')


def _used_today(conn, user_id) -> int:
    return conn.execute(
        "SELECT COUNT(*) FROM music_jobs WHERE user_id = ? AND day = ? AND status != 'error'",
        (user_id, _today())).fetchone()[0]


def _claim(conn, idea_id, key, user_id, output_format) -> str:
    """Check for an existing attachment or active job, then claim under the quota."""
    _schema(conn)
    conn.execute('BEGIN IMMEDIATE')
    try:
        if any(_ready(conn, idea_id, key, fmt) for fmt in FORMATS):
            conn.rollback()
            return 'ready'
        cutoff = f'-{STALE_SECONDS} seconds'
        if conn.execute(
            "SELECT 1 FROM music_jobs WHERE idea_id = ? AND track IN (?, ?) "
            "AND status = 'downloading' AND updated_at >= datetime('now', ?)",
            (idea_id, *(_job_track(key, fmt) for fmt in FORMATS), cutoff),
        ).fetchone():
            conn.rollback()
            return 'busy'
        if _used_today(conn, user_id) >= DAILY_LIMIT:
            conn.rollback()
            return 'limit'
        cur = conn.execute('''
            INSERT INTO music_jobs (idea_id, track, status, phase, progress, error, user_id, day, updated_at)
            VALUES (?, ?, 'downloading', 'finding', 0, NULL, ?, ?, ?)
            ON CONFLICT (idea_id, track) DO UPDATE
               SET status = 'downloading', phase = 'finding', progress = 0, error = NULL, user_id = excluded.user_id,
                   day = excluded.day, updated_at = excluded.updated_at
             WHERE music_jobs.status != 'downloading'
                OR music_jobs.updated_at < datetime('now', ?)''',
            (idea_id, _job_track(key, output_format), user_id, _today(), _now_utc(), cutoff))
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    return 'claimed' if cur.rowcount == 1 else 'busy'


def _ready(conn, idea_id, key, output_format):
    suffix = _suffix(key, output_format)
    return conn.execute(
        "SELECT filename, original_name FROM idea_media "
        "WHERE idea_id = ? AND media_type = 'audio' AND substr(filename, ?) = ? LIMIT 1",
        (idea_id, -len(suffix), suffix),
    ).fetchone()


def _run(idea_id, user_id, username, key, output_format):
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
            _set_job(idea_id, job, phase=phase, progress=round(value, 3))

    try:
        got = _fetch(key, folder, progress, output_format)
        progress(phase='finishing')
        label = f"{got['artist']} - {got['title']}" if got['artist'] else got['title']
        stem = A.sanitize_filename(label.replace('/', '_').replace('\\', '_'))[:120].rstrip('._') or 'song'
        stored = f'{username}/{idea_id}_{stem}{_suffix(key, output_format)}'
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
                row = conn.execute('SELECT media_type FROM ideas WHERE id = ? AND user_id = ?',
                                   (idea_id, user_id)).fetchone()
                if row is None or any(_ready(conn, idea_id, key, fmt) for fmt in FORMATS):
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
                    if key.startswith('yt:'):
                        count_youtube_download(conn, now[:10], size)
                    conn.commit()
            finally:
                conn.close()
        _set_job(idea_id, job, status='done', progress=1)
    except TooLarge:
        A.app.logger.info('music download skipped, over %d bytes: %s', MAX_BYTES, key)
        _set_job(idea_id, job, status='error', progress=0, error=_TOO_LARGE_ERROR)
    except Exception:
        A.app.logger.exception('music download failed for %s', key)
        _set_job(idea_id, job, status='error', progress=0, error=_FRIENDLY_ERROR)
    finally:
        shutil.rmtree(folder, ignore_errors=True)


# --- routes ---

def _note(idea_id):
    """(user_id, username, content) of the caller's own note, or an error response."""
    import app as A
    user_id = A.get_user_id()
    if user_id is None:
        return None, (jsonify({'error': 'Unauthorized'}), 401)
    conn = A.get_conn()
    row = conn.execute(
        'SELECT u.username, i.content FROM users u JOIN ideas i ON i.user_id = u.id '
        'WHERE u.id = ? AND i.id = ?', (user_id, idea_id)).fetchone()
    conn.close()
    if row is None:
        return None, (jsonify({'error': 'Idea not found.'}), 404)
    return (user_id, row[0], row[1] or ''), None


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
    from urllib.parse import quote
    return f'/api/flask/music/cover/{quote(song_filename)}'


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
        subprocess.run(
            ['ffmpeg', '-nostdin', '-loglevel', 'error', '-i', path, '-vn', '-threads', '1',
             '-c:a', 'libmp3lame', '-b:a', '192k', '-f', 'mp3', 'pipe:1'],
            stdout=output, stderr=subprocess.DEVNULL, check=True, timeout=90,
        )
        size = output.tell()
        if size > MAX_BYTES:
            output.close()
            return jsonify({'error': _TOO_LARGE_ERROR}), 413
        output.seek(0)
        response = send_file(output, mimetype='audio/mpeg', as_attachment=True,
                             download_name=os.path.basename(filename)[:-4] + '.mp3')
        response.content_length = size
        response.headers['Cache-Control'] = 'private, no-store'
        response.headers['X-Content-Type-Options'] = 'nosniff'
        return response
    except (OSError, subprocess.SubprocessError):
        output.close()
        return jsonify({'error': "Couldn't make an MP3 copy. Try again in a bit."}), 502


@bp.route('/ideas/<int:idea_id>/music', methods=['DELETE'])
def music_remove(idea_id):
    import app as A
    note, err = _note(idea_id)
    if err:
        return err
    user_id, _, _ = note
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
        for name in unreferenced:
            for root, relative in [('uploads', name), (COVER_DIR, name + '.jpg')]:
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
    note, err = _note(idea_id)
    if err:
        return err
    user_id, username, content = note
    if not _allowed(username):
        return jsonify({'enabled': False, 'tracks': []}), 200
    conn = A.get_conn()
    try:
        _schema(conn)
        playlists = [music_playlists.describe_playlist(conn, key) for key in music_playlists.playlist_keys(content)]
        keys = track_keys(content)
        if playlists:
            jobs = {row[0] for row in conn.execute('SELECT track FROM music_jobs WHERE idea_id = ?', (idea_id,))}
            keys.extend(
                entry['key'] for playlist in playlists for entry in (playlist['entries'] or [])
                if any(_job_track(entry['key'], fmt) in jobs for fmt in FORMATS)
            )
        tracks = [_track(conn, idea_id, key, fmt) for key in dict.fromkeys(keys) for fmt in FORMATS]
        left = max(DAILY_LIMIT - _used_today(conn, user_id), 0)
    finally:
        conn.close()
    return jsonify({'enabled': True, 'tracks': tracks, 'playlists': playlists,
                    'left_today': left, 'daily_limit': DAILY_LIMIT}), 200


@bp.route('/ideas/<int:idea_id>/music/playlist', methods=['POST'])
def music_playlist(idea_id):
    import app as A
    note, err = _note(idea_id)
    if err:
        return err
    _, username, content = note
    if not _allowed(username):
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
        return jsonify(music_playlists.describe_playlist(conn, key)), 200
    finally:
        conn.close()


@bp.route('/ideas/<int:idea_id>/music', methods=['POST'])
def music_download(idea_id):
    import app as A
    note, err = _note(idea_id)
    if err:
        return err
    user_id, username, content = note
    if not _allowed(username):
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
