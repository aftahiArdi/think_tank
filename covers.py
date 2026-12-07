"""Album covers on any audio attachment: uploads, voice memos and downloaded songs.

A cover lives where a downloaded song's automatic cover always has,
uploads/.covers/<audio file>.jpg, so the player, the public page, "save a copy"
and clean-up all find it the same way. A cover the owner picked has a sidecar
<audio file>.json with its colours. If it replaced a song's automatic cover, that
one waits in uploads/.covers-original/ and comes back when the custom cover is
removed. Routes: PUT/DELETE /media/<id>/cover (the note's owner only).
"""
import json
import os
import uuid

from flask import Blueprint, jsonify, request

bp = Blueprint('covers', __name__)

COVER_DIR = os.path.join('uploads', '.covers')
ORIGINAL_DIR = os.path.join('uploads', '.covers-original')
MAX_BYTES = 15 * 1024 * 1024


def _jpg(filename):
    return os.path.join(COVER_DIR, filename + '.jpg')


def _meta(filename):
    return os.path.join(COVER_DIR, filename + '.json')


def _original(filename):
    return os.path.join(ORIGINAL_DIR, filename + '.jpg')


def _write(path, data: bytes):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f'{path}.{uuid.uuid4().hex}.tmp'
    with open(tmp, 'wb') as f:
        f.write(data)
    os.replace(tmp, path)


def _unlink(path):
    try:
        os.remove(path)
    except FileNotFoundError:
        pass


def version(filename):
    """Changes whenever the cover does (its file's modification time), or None."""
    try:
        return int(os.stat(_jpg(filename)).st_mtime_ns // 1_000_000)
    except FileNotFoundError:
        return None


def url(filename):
    """Address of the cover, new whenever the cover changes, or None."""
    from urllib.parse import quote
    v = version(filename)
    return None if v is None else f'/api/flask/music/cover/{quote(filename)}?v={v}'


def custom_palette(filename):
    """Colours of a cover the owner picked, or None."""
    try:
        with open(_meta(filename)) as f:
            return json.load(f).get('palette') or None
    except (FileNotFoundError, ValueError):
        return None


def fields(filename, media_type):
    """Extra keys for an attachment in API responses: cover and its colours."""
    if media_type != 'audio':
        return {}
    cover = url(filename)
    if not cover:
        return {}
    return {'cover': cover, 'cover_palette': custom_palette(filename)}


def set_cover(filename, data: bytes):
    """Square the picture, keep it as this audio's cover, return its colours."""
    import music
    jpeg, palette = music._square_cover(data)
    if os.path.isfile(_jpg(filename)) and not os.path.isfile(_meta(filename)):
        # A song's automatic cover: keep it for when this one is removed.
        os.makedirs(os.path.dirname(_original(filename)), exist_ok=True)
        os.replace(_jpg(filename), _original(filename))
    _write(_jpg(filename), jpeg)
    _write(_meta(filename), json.dumps({'palette': palette}).encode())
    return palette


def remove_cover(filename):
    """Drop a picked cover; a song gets its automatic one back."""
    if not os.path.isfile(_meta(filename)):
        return
    _unlink(_meta(filename))
    if os.path.isfile(_original(filename)):
        os.replace(_original(filename), _jpg(filename))
    else:
        _unlink(_jpg(filename))


def remove_all(filename):
    """Everything cover-related for an attachment that is going away."""
    for path in (_jpg(filename), _meta(filename), _original(filename)):
        _unlink(path)


def copy(src, dst):
    """Give a copied attachment the same cover (public "save a copy")."""
    import shutil
    copied = []
    for a, b in ((_jpg(src), _jpg(dst)), (_meta(src), _meta(dst))):
        if os.path.isfile(a):
            os.makedirs(os.path.dirname(b), exist_ok=True)
            shutil.copyfile(a, b)
            copied.append(b)
    return copied


def _owned_audio(media_id):
    """(filename, media_type) of an attachment on one of the caller's notes, or None."""
    import app as A
    user_id = A.get_user_id()
    conn = A.get_conn()
    try:
        return conn.execute(
            'SELECT m.filename, m.media_type FROM idea_media m JOIN ideas i ON i.id = m.idea_id '
            'WHERE m.id = ? AND i.user_id = ?', (media_id, user_id)).fetchone()
    finally:
        conn.close()


@bp.route('/media/<int:media_id>/cover', methods=['PUT', 'DELETE'])
def media_cover(media_id):
    row = _owned_audio(media_id)
    if row is None:
        return jsonify({'error': 'Not found'}), 404
    filename, media_type = row[0], row[1]
    if media_type != 'audio':
        return jsonify({'error': 'Only audio can have a cover.'}), 400
    if request.method == 'DELETE':
        remove_cover(filename)
        return jsonify(fields(filename, media_type))
    image = request.files.get('image')
    if image is None:
        return jsonify({'error': 'Choose a picture.'}), 400
    data = image.read(MAX_BYTES + 1)
    if not data or len(data) > MAX_BYTES:
        return jsonify({'error': 'That picture is too big (15 MB at most).'}), 400
    try:
        set_cover(filename, data)
    except Exception:
        return jsonify({'error': "That file isn't a picture we can use."}), 400
    return jsonify(fields(filename, media_type))
