"""Link previews (title, description, cover) read by the server itself.

The app used to ask api.microlink.io from the phone. Its free tier allows about
50 lookups a day per device, and nothing was remembered between opens, so on
2026-12-06 previews (Spotify and YouTube playlists, articles) went blank with
429s. It also sent every link in a note to a third party. Now the server reads
the page's Open Graph tags once, keeps the result in `link_previews`, and keeps
a small copy of the cover in uploads/.previews/ (YouTube's cover links expire).

Only public internet addresses are fetched: every hop of a redirect is
resolved and refused if it points at a private, loopback or link-local address,
so a signed-in guest can't use this to reach the home network.
"""
import hashlib
import html
import io
import ipaddress
import os
import re
import socket
import sqlite3
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta

from flask import Blueprint, jsonify, request, send_from_directory

bp = Blueprint('previews', __name__)

PREVIEW_DIR = os.path.join('uploads', '.previews')
OK_TTL = timedelta(days=7)
FAIL_TTL = timedelta(hours=1)
PAGE_MAX = 1_500_000  # bytes of HTML read; og tags live in <head>
IMAGE_MAX = 6_000_000
TIMEOUT = 6
UA = 'Mozilla/5.0 (compatible; ThinkTankPreview/1.0)'
_NAME = re.compile(r'^[0-9a-f]{40}\.webp$')


class Blocked(Exception):
    pass


def _check_host(url):
    """Refuse anything but http(s) on 80/443 to a public address."""
    parts = urllib.parse.urlsplit(url)
    if parts.scheme not in ('http', 'https') or not parts.hostname:
        raise Blocked('scheme')
    port = parts.port or (443 if parts.scheme == 'https' else 80)
    if port not in (80, 443):
        raise Blocked('port')
    try:
        infos = socket.getaddrinfo(parts.hostname, port, proto=socket.IPPROTO_TCP)
    except socket.gaierror:
        raise Blocked('dns')
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if not ip.is_global or ip.is_multicast:
            raise Blocked('private')


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


_opener = urllib.request.build_opener(_NoRedirect)


def _get(url, limit, accept):
    """GET with each redirect hop re-checked. Returns (final_url, content_type, body)."""
    for _ in range(5):
        _check_host(url)
        req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': accept, 'Accept-Language': 'en'})
        try:
            res = _opener.open(req, timeout=TIMEOUT)
        except urllib.error.HTTPError as e:
            if e.code in (301, 302, 303, 307, 308) and e.headers.get('Location'):
                url = urllib.parse.urljoin(url, e.headers['Location'])
                continue
            raise
        with res:
            return url, res.headers.get('Content-Type', ''), res.read(limit + 1)[:limit]
    raise Blocked('redirects')


def fetch_url(url):
    """The address actually fetched. YouTube Music pages need JavaScript, but the
    same playlist on www.youtube.com carries its title and cover."""
    parts = urllib.parse.urlsplit(url)
    if (parts.hostname or '').lower() == 'music.youtube.com' and parts.path == '/playlist':
        return urllib.parse.urlunsplit(('https', 'www.youtube.com', '/playlist', parts.query, ''))
    return url


_META = re.compile(r'<meta\s[^>]*>', re.I)
_ATTR = re.compile(r'([a-zA-Z:_-]+)\s*=\s*("([^"]*)"|\'([^\']*)\')')
_TITLE = re.compile(r'<title[^>]*>(.*?)</title>', re.I | re.S)


def parse_meta(page):
    """Title, description and image from Open Graph / Twitter tags (or <title>)."""
    found = {}
    for tag in _META.findall(page):
        attrs = {m.group(1).lower(): (m.group(3) if m.group(3) is not None else m.group(4)) for m in _ATTR.finditer(tag)}
        key = (attrs.get('property') or attrs.get('name') or '').lower()
        if key and 'content' in attrs and key not in found:
            found[key] = html.unescape(attrs['content']).strip()
    title = found.get('og:title') or found.get('twitter:title')
    if not title:
        m = _TITLE.search(page)
        title = html.unescape(m.group(1)).strip() if m else None
    desc = found.get('og:description') or found.get('twitter:description') or found.get('description')
    if desc and desc.startswith('Share your videos with friends, family, and the world'):
        desc = None  # YouTube's site slogan, not about this page
    image = found.get('og:image') or found.get('og:image:url') or found.get('twitter:image')
    return {'title': (title or None) and title[:300], 'description': (desc or None) and desc[:500], 'image': image or None}


def _save_cover(image_url, key):
    from PIL import Image
    _, ctype, body = _get(image_url, IMAGE_MAX, 'image/*')
    if not ctype.startswith('image/') or len(body) >= IMAGE_MAX:
        return None
    with Image.open(io.BytesIO(body)) as im:
        im = im.convert('RGB')
        im.thumbnail((360, 360), Image.LANCZOS)
        os.makedirs(PREVIEW_DIR, exist_ok=True)
        name = f'{key}.webp'
        tmp = os.path.join(PREVIEW_DIR, name + '.tmp')
        im.save(tmp, 'WEBP', quality=80)
        os.replace(tmp, os.path.join(PREVIEW_DIR, name))
    return name


def _ensure_table(conn):
    conn.execute('''CREATE TABLE IF NOT EXISTS link_previews (
        url TEXT PRIMARY KEY, title TEXT, description TEXT, image_file TEXT,
        ok INTEGER NOT NULL, fetched_at TEXT NOT NULL)''')


def build_preview(url):
    """Fetch and parse one link. Never raises; failures come back with ok=False."""
    try:
        final, ctype, body = _get(fetch_url(url), PAGE_MAX, 'text/html,application/xhtml+xml')
        if 'html' not in ctype:
            return {'ok': False}
        charset = re.search(r'charset=([\w-]+)', ctype)
        page = body.decode(charset.group(1) if charset else 'utf-8', errors='replace')
        meta = parse_meta(page)
        image_file = None
        if meta['image']:
            try:
                image_file = _save_cover(urllib.parse.urljoin(final, meta['image']), hashlib.sha1(url.encode()).hexdigest())
            except Exception:
                image_file = None
        return {'ok': bool(meta['title'] or image_file), 'title': meta['title'], 'description': meta['description'],
                'image_file': image_file}
    except Exception:
        return {'ok': False}


def _payload(url, row):
    host = (urllib.parse.urlsplit(url).hostname or '').removeprefix('www.')
    return {'url': url, 'hostname': host, 'title': row['title'], 'description': row['description'],
            'image': f"/api/flask/link/preview/image/{row['image_file']}" if row['image_file'] else None}


@bp.route('/link/preview', methods=['GET'])
def link_preview():
    import app as A
    if A.get_user_id() is None:
        return jsonify({'error': 'Unauthorized'}), 401
    url = (request.args.get('url') or '').strip()
    if len(url) > 2000 or not re.match(r'^https?://', url):
        return jsonify({'error': 'Bad url'}), 400
    conn = A.get_conn()
    conn.row_factory = sqlite3.Row
    try:
        _ensure_table(conn)
        row = conn.execute('SELECT * FROM link_previews WHERE url = ?', (url,)).fetchone()
        if row:
            age = datetime.now() - datetime.fromisoformat(row['fetched_at'])
            if age < (OK_TTL if row['ok'] else FAIL_TTL):
                return jsonify(_payload(url, row)), 200
    finally:
        conn.close()

    got = build_preview(url)  # network: done without holding the connection
    row = {'title': got.get('title'), 'description': got.get('description'), 'image_file': got.get('image_file')}
    conn = A.get_conn()
    try:
        _ensure_table(conn)
        conn.execute('INSERT OR REPLACE INTO link_previews (url, title, description, image_file, ok, fetched_at) VALUES (?, ?, ?, ?, ?, ?)',
                     (url, row['title'], row['description'], row['image_file'], 1 if got['ok'] else 0, datetime.now().isoformat(timespec='seconds')))
        conn.commit()
    finally:
        conn.close()
    return jsonify(_payload(url, row)), 200


@bp.route('/link/preview/image/<name>', methods=['GET'])
def link_preview_image(name):
    import app as A
    if A.get_user_id() is None or not _NAME.match(name):
        return jsonify({'error': 'Not found'}), 404
    return send_from_directory(os.path.abspath(PREVIEW_DIR), name, mimetype='image/webp', max_age=604800)
