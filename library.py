"""The Library tab: your own attachments and links, by type, newest first."""
from flask import Blueprint, jsonify, request

import covers
import links

bp = Blueprint('library', __name__)

PAGE = 50
_MEDIA = {'audio': ('audio',), 'video': ('video',), 'image': ('image', 'sketch'), 'file': ('file',)}
_LINKS = {'links': None, 'youtube': 'youtube', 'spotify': 'spotify'}   # type -> link kind wanted


def _like(q: str) -> str:
    return '%' + q.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_') + '%'


def _snippet(text) -> str:
    return ' '.join((text or '').split())[:160]


def _media_page(conn, user_id, types, q, cursor):
    where = ['i.user_id = ?', f"m.media_type IN ({','.join('?' * len(types))})"]
    params = [user_id, *types]
    if q:
        # Not m.filename: it starts with the username and note number.
        where.append("(m.original_name LIKE ? ESCAPE '\\' OR i.content LIKE ? ESCAPE '\\')")
        params += [_like(q)] * 2
    if cursor:
        where.append("(COALESCE(i.timestamp, ''), m.id) < (?, ?)")
        params += cursor
    rows = conn.execute(
        'SELECT m.id, m.idea_id, m.filename, m.original_name, m.media_type, m.file_size, '
        'i.timestamp, i.content FROM idea_media m JOIN ideas i ON i.id = m.idea_id '
        f"WHERE {' AND '.join(where)} ORDER BY COALESCE(i.timestamp, '') DESC, m.id DESC LIMIT ?",
        (*params, PAGE + 1)).fetchall()
    items = [{'kind': 'media', 'id': r[0], 'idea_id': r[1], 'filename': r[2], 'original_name': r[3],
              'media_type': r[4], 'file_size': r[5], 'timestamp': r[6], 'snippet': _snippet(r[7]),
              'url': f'/api/flask/uploads/{r[2]}', **covers.fields(r[2], r[4])} for r in rows[:PAGE]]
    last = rows[PAGE - 1] if len(rows) > PAGE else None
    return items, f"{last[6] or ''}|{last[0]}" if last else None


def _add_audio(conn, items):
    """Give each song link its note's audio, so downloaded songs play in place."""
    firsts = [i for i in items if 'content' in i]
    ids = [i['idea_id'] for i in firsts]
    found = {}
    if ids:
        for r in conn.execute(
                'SELECT idea_id, id, filename, media_type, file_size FROM idea_media '
                f"WHERE media_type = 'audio' AND idea_id IN ({','.join('?' * len(ids))}) ORDER BY id", ids):
            found.setdefault(r[0], []).append({'id': r[1], 'filename': r[2], 'media_type': r[3],
                                               'file_size': r[4], 'url': f'/api/flask/uploads/{r[2]}',
                                               **covers.fields(r[2], r[3])})
    for item in firsts:
        item['media'] = found.get(item['idea_id'], [])


def _link_page(conn, user_id, wanted, q, cursor):
    """A page is PAGE notes that have a wanted link. SQL only narrows to notes
    with any link, so rows are read until the page is full."""
    where = ['i.user_id = ?', links.link_sql('i')]
    params = [user_id]
    if q:
        where.append("i.content LIKE ? ESCAPE '\\'")
        params.append(_like(q))
    if cursor:
        where.append("(COALESCE(i.timestamp, ''), i.id) < (?, ?)")
        params += cursor
    rows = conn.execute(
        f"SELECT i.id, i.timestamp, i.content FROM ideas i WHERE {' AND '.join(where)} "
        "ORDER BY COALESCE(i.timestamp, '') DESC, i.id DESC", params)
    items, notes, last, more = [], 0, None, False
    for idea_id, timestamp, content in rows:
        urls = [u for u in links.extract_links(content) if wanted in (None, links.link_kind(u))]
        if not urls:
            continue
        if notes == PAGE:
            more = True
            break
        notes += 1
        last = f"{timestamp or ''}|{idea_id}"
        found = [{'kind': 'link', 'idea_id': idea_id, 'url': u, 'timestamp': timestamp,
                  'snippet': _snippet(content)} for u in urls]
        if wanted:   # YouTube and Spotify: the note's text goes once, on its first link
            found[0]['content'] = content
        items += found
    return items, last if more else None


@bp.route('/library', methods=['GET'])
def library():
    import app as A
    user_id = A.get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    kind = request.args.get('type', 'audio')
    if kind not in _MEDIA and kind not in _LINKS:
        return jsonify({'error': 'Unknown type.'}), 400
    cursor = None
    before = request.args.get('before')
    if before:
        timestamp, sep, row_id = before.rpartition('|')
        if not sep or not row_id.isdigit():   # an empty timestamp is a note without one
            return jsonify({'error': 'Invalid cursor.'}), 400
        cursor = [timestamp, int(row_id)]
    q = request.args.get('q', '').strip()[:200]
    conn = A.get_conn()
    try:
        if kind in _MEDIA:
            items, nxt = _media_page(conn, user_id, _MEDIA[kind], q, cursor)
        else:
            items, nxt = _link_page(conn, user_id, _LINKS[kind], q, cursor)
            _add_audio(conn, items)
    finally:
        conn.close()
    return jsonify({'items': items, 'next': nxt}), 200
