"""Stickers on notes: your own cut-out pictures, dropped anywhere on a note.

Kept apart from app.py like music.py: it adds two tables of its own and files
under uploads/<user>/.stickers/ (so they count toward a guest's storage).

A placement is relative to the note's width: x is 0..1 across, y is in the same
unit downwards from the top of the note's text, size is the sticker's width, rotation is in degrees.
"""
import io
import math
import os
import sqlite3
import uuid
from datetime import datetime, timezone

from flask import Blueprint, g, jsonify, request, send_from_directory

bp = Blueprint('stickers', __name__)

MAX_BYTES = 15 * 1024 * 1024
MAX_PIXELS = 40_000_000       # refused before decoding: a small file can be enormous
SIDE = 512
MAX_TRAY = 200
MAX_ON_NOTE = 40
_FORMATS = ('PNG', 'JPEG', 'WEBP', 'GIF', 'HEIF')
_RANGES = {'x': (0.0, 1.0), 'y': (-3.0, 60.0), 'size': (0.08, 1.0)}


def ensure_schema(cursor):
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS stickers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            filename TEXT NOT NULL,
            width INTEGER NOT NULL,
            height INTEGER NOT NULL,
            hidden INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        )''')
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS idea_stickers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            idea_id INTEGER NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
            sticker_id INTEGER NOT NULL REFERENCES stickers(id) ON DELETE CASCADE,
            x REAL NOT NULL, y REAL NOT NULL, size REAL NOT NULL, rotation REAL NOT NULL
        )''')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_stickers_user ON stickers(user_id)')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_idea_stickers_idea ON idea_stickers(idea_id)')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_idea_stickers_sticker ON idea_stickers(sticker_id)')


def _app():
    import app  # late: app.py imports this module
    return app


def _url(sticker_id):
    return f'/api/flask/stickers/{sticker_id}/image'


def _public(row):
    return {'id': row['id'], 'url': _url(row['id']), 'width': row['width'], 'height': row['height']}


def _prepare(data: bytes):
    """The picture trimmed to its ink, at most SIDE across, as WebP without
    metadata. None if it isn't a picture we take or has nothing visible."""
    from PIL import Image, ImageOps
    try:
        with Image.open(io.BytesIO(data)) as im:
            if im.format not in _FORMATS or im.width * im.height > MAX_PIXELS:
                return None
            out = ImageOps.exif_transpose(im).convert('RGBA')
        box = out.getchannel('A').point(lambda a: 255 if a > 8 else 0).getbbox()
        if not box:
            return None
        out = out.crop(box)
        out.thumbnail((SIDE, SIDE), Image.LANCZOS)
        out.info.clear()
        saved = io.BytesIO()
        out.save(saved, 'WEBP', quality=86, method=4)
        return saved.getvalue(), out.width, out.height
    except Exception:
        return None


def _drop_unused(conn, user_id):
    """Forget stickers taken out of the tray once no note uses them."""
    rows = conn.execute(
        'SELECT id, filename FROM stickers s WHERE user_id = ? AND hidden = 1 '
        'AND NOT EXISTS (SELECT 1 FROM idea_stickers p WHERE p.sticker_id = s.id)', (user_id,)).fetchall()
    conn.executemany('DELETE FROM stickers WHERE id = ?', [(r['id'],) for r in rows])
    return [r['filename'] for r in rows]


def _remove_files(names):
    for name in names:
        try:
            os.remove(os.path.join('uploads', name))
        except OSError:
            pass


@bp.route('/stickers', methods=['GET'])
def tray():
    A = _app()
    user_id = A.get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    conn = A.get_conn()
    rows = conn.execute('SELECT id, width, height FROM stickers WHERE user_id = ? AND hidden = 0 '
                        'ORDER BY id DESC', (user_id,)).fetchall()
    conn.close()
    return jsonify({'stickers': [_public(r) for r in rows]})


@bp.route('/stickers', methods=['POST'])
def add():
    A = _app()
    user_id = A.get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    if (request.content_length or 0) > MAX_BYTES:
        return jsonify({'error': 'That picture is over 15 MB.'}), 413
    file = request.files.get('file')
    uploaded = file.read(MAX_BYTES + 1) if file else b''
    made = _prepare(uploaded) if uploaded else None
    if not made:
        return jsonify({'error': "That doesn't look like a picture we can use."}), 400
    data, width, height = made
    conn = A.get_conn()
    try:
        conn.execute('BEGIN IMMEDIATE')  # two uploads at once must not pass the limit
        count = conn.execute('SELECT COUNT(*) FROM stickers WHERE user_id = ? AND hidden = 0',
                             (user_id,)).fetchone()[0]
        if count >= MAX_TRAY:
            return jsonify({'error': f'Your tray is full ({MAX_TRAY}). Remove some first.'}), 409
        # The folder name comes from the database row, never the request header.
        username = conn.execute('SELECT username FROM users WHERE id = ?', (user_id,)).fetchone()[0]
        name = f'{username}/.stickers/{uuid.uuid4().hex}.webp'
        path = os.path.join('uploads', name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'wb') as f:
            f.write(data)
        cur = conn.execute(
            'INSERT INTO stickers (user_id, filename, width, height, created_at) VALUES (?, ?, ?, ?, ?)',
            (user_id, name, width, height, datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S')))
        conn.commit()
        g.uploaded_file_bytes = len(uploaded)
        return jsonify({'id': cur.lastrowid, 'url': _url(cur.lastrowid), 'width': width, 'height': height}), 201
    finally:
        conn.close()


@bp.route('/stickers/<int:sticker_id>', methods=['DELETE'])
def remove(sticker_id):
    A = _app()
    user_id = A.get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    conn = A.get_conn()
    try:
        cur = conn.execute('UPDATE stickers SET hidden = 1 WHERE id = ? AND user_id = ? AND hidden = 0',
                           (sticker_id, user_id))
        if not cur.rowcount:
            return jsonify({'error': 'Sticker not found.'}), 404
        gone = _drop_unused(conn, user_id)
        conn.commit()
    finally:
        conn.close()
    _remove_files(gone)
    return jsonify({'message': 'Removed.'})


@bp.route('/stickers/<int:sticker_id>/image', methods=['GET'])
def image(sticker_id):
    """Yours, or on a note shared with your circle."""
    A = _app()
    user_id = A.get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    guest = A._is_guest(user_id)
    conn = A.get_conn()
    row = conn.execute(
        f'''SELECT s.filename FROM stickers s WHERE s.id = ? AND (s.user_id = ? OR EXISTS (
              SELECT 1 FROM idea_stickers p JOIN ideas i ON i.id = p.idea_id
              JOIN shared_feed sf ON sf.idea_id = i.id
              WHERE p.sticker_id = s.id AND {A._guest_sql('i.user_id')} = ?))''',
        (sticker_id, user_id, guest)).fetchone()
    conn.close()
    if not row:
        return jsonify({'error': 'Not found'}), 404
    response = send_from_directory(os.path.abspath('uploads'), row['filename'], mimetype='image/webp')
    response.headers['X-Content-Type-Options'] = 'nosniff'
    return response


def _note_owner(conn, A, idea_id, user_id):
    """The note's owner if this user may see it, else None."""
    row = conn.execute(
        f'''SELECT i.user_id, sf.id AS shared, {A._guest_sql('i.user_id')} AS guest
            FROM ideas i LEFT JOIN shared_feed sf ON sf.idea_id = i.id WHERE i.id = ?''',
        (idea_id,)).fetchone()
    if not row:
        return None
    if row['user_id'] == user_id or (row['shared'] and row['guest'] == A._is_guest(user_id)):
        return row['user_id']
    return None


@bp.route('/ideas/<int:idea_id>/stickers', methods=['GET'])
def placed(idea_id):
    A = _app()
    user_id = A.get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    conn = A.get_conn()
    try:
        if _note_owner(conn, A, idea_id, user_id) is None:
            return jsonify({'error': 'Idea not found.'}), 404
        rows = conn.execute(
            'SELECT p.sticker_id, p.x, p.y, p.size, p.rotation, s.width, s.height '
            'FROM idea_stickers p JOIN stickers s ON s.id = p.sticker_id '
            'WHERE p.idea_id = ? ORDER BY p.id', (idea_id,)).fetchall()
    finally:
        conn.close()
    return jsonify({'stickers': [{**dict(r), 'url': _url(r['sticker_id'])} for r in rows]})


def _number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError
    return float(value)


def _parse(items):
    out = []
    for item in items:
        row = {k: min(max(_number(item[k]), low), high) for k, (low, high) in _RANGES.items()}
        row['rotation'] = _number(item['rotation']) % 360
        row['sticker_id'] = int(_number(item['sticker_id']))
        out.append(row)
    return out


@bp.route('/ideas/<int:idea_id>/stickers', methods=['PUT'])
def save(idea_id):
    """Replace everything on the note, bottom sticker first."""
    A = _app()
    user_id = A.get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    body = request.get_json(silent=True)
    items = body.get('stickers') if isinstance(body, dict) else None
    if not isinstance(items, list) or len(items) > MAX_ON_NOTE:
        return jsonify({'error': f'A note holds up to {MAX_ON_NOTE} stickers.'}), 400
    try:
        rows = _parse(items)
    except (KeyError, TypeError, ValueError, OverflowError):
        return jsonify({'error': 'Bad sticker position.'}), 400
    conn = A.get_conn()
    try:
        conn.execute('BEGIN IMMEDIATE')
        if _note_owner(conn, A, idea_id, user_id) != user_id:
            return jsonify({'error': 'Idea not found.'}), 404
        mine = {r[0] for r in conn.execute('SELECT id FROM stickers WHERE user_id = ?', (user_id,))}
        if any(r['sticker_id'] not in mine for r in rows):
            return jsonify({'error': 'Unknown sticker.'}), 400
        conn.execute('DELETE FROM idea_stickers WHERE idea_id = ?', (idea_id,))
        conn.executemany(
            'INSERT INTO idea_stickers (idea_id, sticker_id, x, y, size, rotation) VALUES (?, ?, ?, ?, ?, ?)',
            [(idea_id, r['sticker_id'], r['x'], r['y'], r['size'], r['rotation']) for r in rows])
        gone = _drop_unused(conn, user_id)
        conn.commit()
    finally:
        conn.close()
    _remove_files(gone)
    return jsonify({'message': 'Saved.'})
