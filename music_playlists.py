"""Find playlist links in notes and cache their public track lists."""
import json
import re
from urllib.parse import parse_qs, urlsplit

from links import extract_links

YOUTUBE_HOSTS = {'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'}
TRACK_LIMIT = 100
CACHE_SECONDS = 3600


def playlist_keys(content):
    keys = []
    for url in extract_links(content):
        try:
            parts = urlsplit(url)
            host = parts.hostname
        except ValueError:
            continue
        if parts.scheme != 'https':
            continue
        if host in YOUTUBE_HOSTS and parts.path.rstrip('/') == '/playlist':
            ident = next(iter(parse_qs(parts.query).get('list', ())), '')
            if re.fullmatch(r'[a-zA-Z0-9_-]{10,120}', ident):
                keys.append(f'yt:{ident}')
        elif host == 'open.spotify.com':
            match = re.fullmatch(r'/(?:intl-[a-z-]+/)?playlist/([a-zA-Z0-9]{22})/?', parts.path)
            if match:
                keys.append(f'sp:{match[1]}')
    return list(dict.fromkeys(keys))


def ensure_schema(conn):
    conn.execute('''
        CREATE TABLE IF NOT EXISTS music_playlists (
            playlist TEXT PRIMARY KEY,
            payload TEXT NOT NULL,
            loaded_at INTEGER NOT NULL
        )
    ''')


def cached_playlist(conn, key, fresh=False):
    row = conn.execute(
        "SELECT payload FROM music_playlists WHERE playlist = ? "
        "AND (? = 0 OR loaded_at >= unixepoch() - ?)",
        (key, int(fresh), CACHE_SECONDS),
    ).fetchone()
    return json.loads(row[0]) if row else None


def store_playlist(conn, key, payload):
    conn.execute(
        "INSERT INTO music_playlists VALUES (?, ?, unixepoch()) "
        "ON CONFLICT(playlist) DO UPDATE SET payload = excluded.payload, loaded_at = excluded.loaded_at",
        (key, json.dumps(payload)),
    )
    conn.commit()


def describe_playlist(conn, key):
    source = key.split(':', 1)[0]
    data = cached_playlist(conn, key, fresh=True)
    if data is None:
        return {'key': key, 'source': source, 'entries': None, 'title': None, 'truncated': False}
    return {'key': key, 'source': source, **data}


def _youtube(ident):
    from yt_dlp import YoutubeDL

    opts = {
        'quiet': True, 'no_warnings': True, 'extract_flat': 'in_playlist',
        'playlistend': TRACK_LIMIT + 1, 'socket_timeout': 8,
        'retries': 1, 'extractor_retries': 1,
    }
    url = f'https://www.youtube.com/playlist?list={ident}'
    with YoutubeDL(opts) as ydl:
        playlist = ydl.extract_info(url, download=False)
        entries = list(playlist.get('entries') or [])
    return playlist.get('title'), entries, len(entries) > TRACK_LIMIT


def _spotify(ident, client):
    metadata = client.playlist(ident, fields='name')
    entries = []
    more = False
    for offset in range(0, TRACK_LIMIT, 50):
        page = client.playlist_items(ident, limit=50, offset=offset, additional_types=('track',))
        entries.extend(item.get('item') or item.get('track') for item in page.get('items', ()) if item)
        more = bool(page.get('next'))
        if not more:
            break
    return metadata.get('name'), entries, more


def load_playlist(key, spotify_client):
    source, ident = key.split(':', 1)
    if source == 'yt':
        title, entries, truncated = _youtube(ident)
        id_pattern = r'[a-zA-Z0-9_-]{11}'
    else:
        title, entries, truncated = _spotify(ident, spotify_client())
        id_pattern = r'[a-zA-Z0-9]{22}'
    tracks = {}
    for entry in entries[:TRACK_LIMIT]:
        if not entry or entry.get('is_local') or entry.get('availability') in ('private', 'premium_only'):
            continue
        if source == 'sp' and entry.get('type') not in (None, 'track'):
            continue
        track_id = entry.get('id') or ''
        name = entry.get('title') or entry.get('name')
        if name and re.fullmatch(id_pattern, track_id):
            tracks[f'{source}:{track_id}'] = str(name)[:250]
    return {'title': str(title or 'Playlist')[:250], 'truncated': truncated,
            'entries': [{'key': key, 'title': name} for key, name in tracks.items()]}
