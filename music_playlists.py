"""Find playlist links in notes and cache their public track lists."""
import json
import re
from urllib.parse import parse_qs, urlsplit

from links import extract_links

YOUTUBE_HOSTS = {'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'}
ARTWORK_HOSTS = {
    'i.ytimg.com', 'lh3.googleusercontent.com',
    'i.scdn.co', 'mosaic.scdn.co', 'image-cdn-fa.spotifycdn.com',
}
TRACK_LIMIT = 100
CACHE_SECONDS = 3600
SPOTIFY_ARTWORK_VERSION = 1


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
            match = re.fullmatch(r'/(?:intl-[a-z-]+/)?(playlist|album)/([a-zA-Z0-9]{22})/?', parts.path)
            if match:
                keys.append(f'{"sp" if match[1] == "playlist" else "sp-album"}:{match[2]}')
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
    data = json.loads(row[0]) if row else None
    if not fresh or data is None:
        return data
    if 'entry_count' not in data:
        return None
    # Old Spotify entries may have dropped a cover from Spotify's newer CDN.
    if key.startswith(('sp:', 'sp-album:')) and data.get('artwork_version') != SPOTIFY_ARTWORK_VERSION:
        return None
    return data


def store_playlist(conn, key, payload):
    if key.startswith(('sp:', 'sp-album:')):
        payload = {**payload, 'artwork_version': SPOTIFY_ARTWORK_VERSION}
    conn.execute(
        "INSERT INTO music_playlists VALUES (?, ?, unixepoch()) "
        "ON CONFLICT(playlist) DO UPDATE SET payload = excluded.payload, loaded_at = excluded.loaded_at",
        (key, json.dumps(payload)),
    )
    conn.commit()


def artwork_url(idea_id, key, track=None):
    from urllib.parse import urlencode

    params = {'playlist': key}
    if track:
        params['track'] = track
    return f'/api/flask/ideas/{idea_id}/music/playlist-artwork?{urlencode(params)}'


def describe_playlist(conn, key, idea_id):
    source = 'yt' if key.startswith('yt:') else 'sp'
    data = cached_playlist(conn, key, fresh=True)
    if data is None:
        return {'key': key, 'source': source, 'entries': None, 'title': None, 'truncated': False,
                'entry_count': None, 'artwork': None}
    return {
        'key': key, 'source': source, 'title': data['title'],
        'entry_count': data['entry_count'], 'truncated': data['truncated'],
        'artwork': artwork_url(idea_id, key) if data.get('artwork') else None,
        'entries': [
            {**entry, 'artwork': artwork_url(idea_id, key, entry['key'])
             if entry.get('artwork') and entry['artwork'] != data.get('artwork') else None}
            for entry in data['entries']
        ],
    }


def safe_artwork(url):
    try:
        parts = urlsplit(url or '')
        if (parts.scheme == 'https' and parts.hostname in ARTWORK_HOSTS
                and parts.port in (None, 443) and not parts.username and not parts.password):
            return url
    except ValueError:
        pass
    return None


def _artwork(data):
    if not data:
        return None
    images = data.get('images') or data.get('thumbnails') or []
    images = sorted(images, key=lambda item: abs((item.get('width') or 320) - 320))
    return next((url for item in images if (url := safe_artwork(item.get('url')))), None) or safe_artwork(data.get('thumbnail'))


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
    total = playlist.get('playlist_count')
    count = max(len(entries), total) if isinstance(total, int) else len(entries)
    return playlist, entries, count, count > TRACK_LIMIT


def _spotify(ident, client, album):
    metadata = client.album(ident) if album else client.playlist(ident, fields='name,images')
    entries = []
    more = False
    count = 0
    for offset in range(0, TRACK_LIMIT, 50):
        page = (client.album_tracks(ident, limit=50, offset=offset) if album else
                client.playlist_items(ident, limit=50, offset=offset, additional_types=('track',)))
        items = page.get('items', ())
        entries.extend(items if album else (item.get('item') or item.get('track') if item else None for item in items))
        count = page.get('total') or count + len(items)
        more = bool(page.get('next'))
        if not more:
            break
    return metadata, entries, count, more


def load_playlist(key, spotify_client):
    source, ident = key.split(':', 1)
    if source == 'yt':
        metadata, entries, count, truncated = _youtube(ident)
        id_pattern = r'[a-zA-Z0-9_-]{11}'
    else:
        metadata, entries, count, truncated = _spotify(ident, spotify_client(), source == 'sp-album')
        source = 'sp'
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
            track_art = _artwork(entry.get('album')) or _artwork(entry)
            if source == 'yt' and not track_art:
                track_art = f'https://i.ytimg.com/vi/{track_id}/hqdefault.jpg'
            tracks[f'{source}:{track_id}'] = {'title': str(name)[:250], 'artwork': track_art}
    artwork = _artwork(metadata) or next((item['artwork'] for item in tracks.values() if item['artwork']), None)
    return {'title': str(metadata.get('title') or metadata.get('name') or 'Playlist')[:250],
            'truncated': truncated, 'entry_count': max(count, len(entries)), 'artwork': artwork,
            'entries': [{'key': key, **item} for key, item in tracks.items()]}
