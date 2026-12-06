"""Public links: a read-only page for one note that anyone with the link can open.

The owner creates a link (an unguessable 128-bit token) from the note. The
page shows the note's text and attachments (photos, sketches, videos, songs,
voice memos, files). It never shows who wrote it or where. The note's thread
(its text-only follow-ups) is left out unless the owner switches it on for
that link.
Stopping sharing revokes the token at once; deleting the note ends it too.

Only the Next.js server calls the /public/* routes (with the internal key),
for its /s/<token> page; the browser never talks to Flask directly. Open-signup
guests can't create links, so strangers can't use the server to host files.
"""
import os
import re
import secrets
import sqlite3
import subprocess
import tempfile
import threading
from datetime import datetime

from flask import Blueprint, jsonify, request, send_file, send_from_directory

bp = Blueprint('public_links', __name__)

_TOKEN = re.compile(r'^[A-Za-z0-9_-]{22}$')
_SONG = re.compile(r'\.(?:yt-[A-Za-z0-9_-]{11}|sp-[A-Za-z0-9]{22})\.(?:m4a|mp3)$')


@bp.after_app_request
def _harden_public_responses(response):
    # Same protection as /uploads/: a shared file is never run as a page on the
    # app's origin, nothing is cached (so "Stop sharing" takes effect at once),
    # and search engines leave it alone.
    if request.path.startswith('/public/'):
        response.headers['Cache-Control'] = 'private, no-store'
        response.headers['X-Content-Type-Options'] = 'nosniff'
        response.headers['X-Robots-Tag'] = 'noindex, nofollow, noarchive'
        if '/media/' in request.path or '/cover/' in request.path:
            response.headers['Content-Security-Policy'] = (
                "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'")
    return response


def _ensure_table(conn):
    conn.execute('''CREATE TABLE IF NOT EXISTS public_links (
        token TEXT PRIMARY KEY,
        idea_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        revoked_at TEXT,
        views INTEGER NOT NULL DEFAULT 0,
        include_thread INTEGER NOT NULL DEFAULT 0)''')
    conn.execute('CREATE INDEX IF NOT EXISTS public_links_idea ON public_links (idea_id)')


def _owned(conn, idea_id, user_id):
    return conn.execute('SELECT 1 FROM ideas WHERE id = ? AND user_id = ?', (idea_id, user_id)).fetchone() is not None


def _active(conn, idea_id):
    return conn.execute(
        'SELECT token, created_at, views, include_thread FROM public_links WHERE idea_id = ? AND revoked_at IS NULL '
        'ORDER BY created_at DESC LIMIT 1', (idea_id,)).fetchone()


def _link_json(row):
    return ({'token': row[0], 'path': f'/s/{row[0]}', 'created_at': row[1], 'views': row[2],
             'include_thread': bool(row[3])} if row else None)


@bp.route('/ideas/<int:idea_id>/public-link', methods=['GET', 'POST', 'DELETE'])
def manage_public_link(idea_id):
    import app as A
    user_id = A.get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    conn = A.get_conn()
    try:
        _ensure_table(conn)
        if not _owned(conn, idea_id, user_id):
            return jsonify({'error': 'Not found'}), 404
        allowed = not A._is_guest(user_id)
        has_thread = conn.execute('SELECT 1 FROM ideas WHERE parent_id = ? AND in_thread = 1 LIMIT 1',
                                  (idea_id,)).fetchone() is not None
        if request.method == 'GET':
            return jsonify({'allowed': allowed, 'has_thread': has_thread, 'link': _link_json(_active(conn, idea_id))})
        if request.method == 'DELETE':
            conn.execute('UPDATE public_links SET revoked_at = ? WHERE idea_id = ? AND revoked_at IS NULL',
                         (datetime.now(A.VANCOUVER_TZ).strftime('%Y-%m-%d %H:%M:%S'), idea_id))
            conn.commit()
            return jsonify({'allowed': allowed, 'has_thread': has_thread, 'link': None})
        if not allowed:
            return jsonify({'error': 'Public links are for members only.'}), 403
        include = (request.get_json(silent=True) or {}).get('include_thread')
        conn.execute('BEGIN IMMEDIATE')  # one active link per note, even with two taps at once
        row = _active(conn, idea_id)
        if row is None:
            token = secrets.token_urlsafe(16)  # 22 characters, 128 bits
            now = datetime.now(A.VANCOUVER_TZ).strftime('%Y-%m-%d %H:%M:%S')
            conn.execute('INSERT INTO public_links (token, idea_id, user_id, created_at, include_thread) '
                         'VALUES (?, ?, ?, ?, ?)', (token, idea_id, user_id, now, int(include is True)))
        elif include is not None:
            # Same link, thread switched on or off.
            conn.execute('UPDATE public_links SET include_thread = ? WHERE token = ?', (int(include is True), row[0]))
        row = _active(conn, idea_id)
        conn.commit()
        return jsonify({'allowed': True, 'has_thread': has_thread, 'link': _link_json(row)}), 201
    finally:
        conn.close()


def _resolve(conn, token):
    """The note behind a live token, or None. A revoked link, a deleted note, or
    an owner who has since been blocked all read as 'not found'."""
    if not _TOKEN.match(token or ''):
        return None
    _ensure_table(conn)
    return conn.execute(
        '''SELECT i.id, i.content, i.timestamp, p.include_thread FROM public_links p
           JOIN ideas i ON i.id = p.idea_id AND i.user_id = p.user_id
           WHERE p.token = ? AND p.revoked_at IS NULL
             AND COALESCE((SELECT blocked FROM google_accounts g WHERE g.user_id = p.user_id), 0) = 0''',
        (token,)).fetchone()


def _media_kind(media_type, filename):
    if media_type == 'audio':
        return 'song' if _SONG.search(filename) else 'voice'
    return {'image': 'image', 'sketch': 'image', 'video': 'video', 'file': 'file'}.get(media_type, 'file')


def _internal_only():
    import app as A
    # Flask's global gate already requires the key; this keeps the rule explicit.
    return A._has_internal_key() and request.headers.get('X-Think-Tank-Public') == '1'


@bp.route('/public/<token>', methods=['GET'])
def public_note(token):
    import app as A
    if not _internal_only():
        return jsonify({'error': 'Not found'}), 404
    conn = A.get_conn()
    try:
        note = _resolve(conn, token)
        if note is None:
            return jsonify({'error': 'Not found'}), 404
        media = []
        for position, (filename, original, media_type, size) in enumerate(conn.execute(
                'SELECT filename, original_name, media_type, file_size FROM idea_media WHERE idea_id = ? ORDER BY id',
                (note[0],))):
            kind = _media_kind(media_type, filename)
            # Addressed by position in the note, so no internal number leaves the server.
            item = {'id': position, 'kind': kind, 'name': original or os.path.basename(filename), 'size': size}
            if kind == 'song':
                label = re.sub(r'\.(m4a|mp3)$', '', original or '')
                artist, _, title = label.partition(' - ')
                item.update(title=title or label, artist=artist if title else None,
                            cover=os.path.isfile(os.path.join('uploads', '.covers', filename + '.jpg')))
            media.append(item)
        thread = []
        if note[3]:
            # Follow-ups only (in_thread = 1): text, time and how deep each sits.
            # Internal note numbers stay on the server.
            rows = conn.execute(
                '''WITH RECURSIVE t(id) AS (
                       SELECT id FROM ideas WHERE parent_id = ? AND in_thread = 1
                       UNION ALL
                       SELECT i.id FROM ideas i JOIN t ON i.parent_id = t.id WHERE i.in_thread = 1)
                   SELECT i.id, i.parent_id, i.content, i.timestamp FROM ideas i JOIN t ON t.id = i.id
                   ORDER BY i.timestamp, i.id''', (note[0],)).fetchall()
            children = {}
            for r in rows:
                children.setdefault(r[1], []).append(r)
            stack = [(r, 1) for r in reversed(children.get(note[0], []))]
            while stack:
                r, depth = stack.pop()
                thread.append({'content': r[2] or '', 'timestamp': r[3], 'depth': depth})
                stack.extend((c, depth + 1) for c in reversed(children.get(r[0], [])))
        conn.execute('UPDATE public_links SET views = views + 1 WHERE token = ?', (token,))
        conn.commit()
        return jsonify({'content': note[1] or '', 'timestamp': note[2], 'media': media, 'thread': thread})
    finally:
        conn.close()


def _public_media(token, media_id):
    import app as A
    conn = A.get_conn()
    try:
        note = _resolve(conn, token)
        if note is None:
            return None
        row = conn.execute('SELECT filename FROM idea_media WHERE idea_id = ? ORDER BY id LIMIT 1 OFFSET ?',
                           (note[0], media_id)).fetchone()
        return row[0] if row else None
    finally:
        conn.close()


@bp.route('/public/<token>/media/<int:media_id>', methods=['GET'])
def public_media(token, media_id):
    import app as A
    if not _internal_only():
        return jsonify({'error': 'Not found'}), 404
    filename = _public_media(token, media_id)
    if filename is None:
        return jsonify({'error': 'Not found'}), 404
    width = request.args.get('w', type=int)
    if width in A.THUMB_WIDTHS:
        path = A._make_thumb(filename, width)
        if path:
            return send_from_directory(os.path.dirname(os.path.abspath(path)), os.path.basename(path),
                                       mimetype='image/webp')
    return A._send_upload(filename)


@bp.route('/public/<token>/cover/<int:media_id>', methods=['GET'])
def public_cover(token, media_id):
    if not _internal_only():
        return jsonify({'error': 'Not found'}), 404
    filename = _public_media(token, media_id)
    path = os.path.join('uploads', '.covers', (filename or '') + '.jpg')
    if filename is None or not os.path.isfile(path):
        return jsonify({'error': 'Not found'}), 404
    return send_from_directory(os.path.abspath(os.path.join('uploads', '.covers')), filename + '.jpg',
                               mimetype='image/jpeg')


# MP3 conversion runs ffmpeg, so a public visitor can start at most two at once.
_ENCODERS = threading.BoundedSemaphore(2)


@bp.route('/public/<token>/mp3/<int:media_id>', methods=['GET'])
def public_mp3(token, media_id):
    """Download a shared audio attachment as MP3, named after the original file."""
    import app as A
    import music
    if not _internal_only():
        return jsonify({'error': 'Not found'}), 404
    conn = A.get_conn()
    try:
        note = _resolve(conn, token)
        row = note and conn.execute(
            'SELECT filename, original_name, media_type FROM idea_media WHERE idea_id = ? ORDER BY id LIMIT 1 OFFSET ?',
            (note[0], media_id)).fetchone()
    finally:
        conn.close()
    if not row or row[2] != 'audio':
        return jsonify({'error': 'Not found'}), 404
    filename, original = row[0], row[1] or os.path.basename(row[0])
    path = os.path.join('uploads', filename)
    if not os.path.isfile(path):
        return jsonify({'error': 'Not found'}), 404
    name = os.path.splitext(original)[0] + '.mp3'
    if filename.lower().endswith('.mp3'):
        return send_file(os.path.abspath(path), mimetype='audio/mpeg', as_attachment=True, download_name=name)
    if not _ENCODERS.acquire(blocking=False):
        return jsonify({'error': 'Busy, try again in a moment.'}), 503
    output = tempfile.TemporaryFile()
    try:
        size = music._encode_mp3(path, output)
    except Exception:
        output.close()
        return jsonify({'error': "Couldn't make an MP3."}), 502
    finally:
        _ENCODERS.release()
    response = send_file(output, mimetype='audio/mpeg', as_attachment=True, download_name=name)
    response.content_length = size
    return response


@bp.route('/public-links/<token>/save', methods=['POST'])
def save_public_note(token):
    """Copy a shared note (text and attachments, never the thread) into the
    signed-in user's own notes. Saving the same link twice returns the first copy."""
    import shutil
    import app as A
    user_id = A.get_user_id()
    if user_id is None:
        return jsonify({'error': 'Sign in to save this.'}), 401
    conn = A.get_conn()
    try:
        note = _resolve(conn, token)
        if note is None:
            return jsonify({'error': 'Not found'}), 404
        conn.execute('''CREATE TABLE IF NOT EXISTS public_link_saves (
            token TEXT NOT NULL, user_id INTEGER NOT NULL, idea_id INTEGER NOT NULL,
            PRIMARY KEY (token, user_id))''')
        done = conn.execute('SELECT s.idea_id FROM public_link_saves s JOIN ideas i ON i.id = s.idea_id '
                            'WHERE s.token = ? AND s.user_id = ?', (token, user_id)).fetchone()
        if done:
            return jsonify({'id': done[0], 'already': True})
        username = conn.execute('SELECT username FROM users WHERE id = ?', (user_id,)).fetchone()[0]
        media = conn.execute('SELECT filename, original_name, media_type, file_size FROM idea_media '
                             'WHERE idea_id = ? ORDER BY id', (note[0],)).fetchall()
        media = [m for m in media if os.path.isfile(os.path.join('uploads', m[0]))]
        total = sum(os.path.getsize(os.path.join('uploads', m[0])) for m in media)
        if A._is_guest(user_id) and A._disk_used(username) + total > A.GUEST_STORAGE_BYTES:
            return jsonify({'error': 'Not enough space in your account to save these files.'}), 413
        kind = conn.execute('SELECT media_type FROM ideas WHERE id = ?', (note[0],)).fetchone()[0] or 'text'
        now = datetime.now(A.VANCOUVER_TZ).strftime('%Y-%m-%d %H:%M:%S')
        conn.execute('BEGIN IMMEDIATE')
        new_id = conn.execute('INSERT INTO ideas (content, timestamp, user_id, media_type, has_media) '
                              'VALUES (?, ?, ?, ?, ?)',
                              (note[1] or '', now, user_id, kind, 1 if media else 0)).lastrowid
        root = os.path.realpath('uploads')
        copied = []
        try:
            for filename, original, media_type, size in media:
                stored = f"{username}/{new_id}_{re.sub(r'^[0-9]+_', '', os.path.basename(filename))}"
                target = os.path.join('uploads', stored)
                if not os.path.realpath(target).startswith(root + os.sep):
                    raise OSError('bad path')
                os.makedirs(os.path.dirname(target), exist_ok=True)
                shutil.copyfile(os.path.join('uploads', filename), target)
                copied.append(target)
                cover = os.path.join('uploads', '.covers', filename + '.jpg')
                if os.path.isfile(cover):
                    os.makedirs(os.path.dirname(os.path.join('uploads', '.covers', stored)), exist_ok=True)
                    shutil.copyfile(cover, os.path.join('uploads', '.covers', stored + '.jpg'))
                    copied.append(os.path.join('uploads', '.covers', stored + '.jpg'))
                conn.execute('INSERT INTO idea_media (idea_id, filename, original_name, media_type, file_size, '
                             'created_at) VALUES (?, ?, ?, ?, ?, ?)',
                             (new_id, stored, original, media_type, size, now))
            conn.execute('INSERT INTO public_link_saves (token, user_id, idea_id) VALUES (?, ?, ?) '
                         'ON CONFLICT (token, user_id) DO UPDATE SET idea_id = excluded.idea_id',
                         (token, user_id, new_id))
            conn.commit()
        except Exception:
            A.app.logger.exception('Saving a public note failed')
            conn.rollback()
            for path in copied:
                try:
                    os.remove(path)
                except OSError:
                    pass
            return jsonify({'error': "Couldn't save it. Try again."}), 500
        return jsonify({'id': new_id, 'already': False}), 201
    finally:
        conn.close()
