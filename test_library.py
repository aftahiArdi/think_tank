import sqlite3

import pytest

import app as flask_app
from library import PAGE

H = {'X-Think-Tank-User': 'me'}


@pytest.fixture
def cl(tmp_path, monkeypatch):
    monkeypatch.setattr(flask_app, 'DB_PATH', str(tmp_path / 'n.db'))
    flask_app.init_db()
    for uid, name in ((1, 'me'), (2, 'other')):
        sql("INSERT OR IGNORE INTO users (id, username, password_hash, created_at) VALUES (?, ?, 'x', 'now')", (uid, name))
    return flask_app.app.test_client()


def sql(q, args=()):
    conn = sqlite3.connect(flask_app.DB_PATH)
    cur = conn.execute(q, args)
    conn.commit()
    last = cur.lastrowid
    conn.close()
    return last


def note(content, ts='2026-12-01 10:00:00', user=1):
    return sql('INSERT INTO ideas (content, timestamp, user_id) VALUES (?, ?, ?)', (content, ts, user))


def media(idea, name, kind='audio'):
    sql("INSERT INTO idea_media (idea_id, filename, original_name, media_type, file_size, created_at) "
        "VALUES (?, ?, ?, ?, 3, 'now')", (idea, f'me/{idea}_{name}', name, kind))


def get(cl, **params):
    res = cl.get('/library', query_string=params, headers=H)
    assert res.status_code == 200, res.get_json()
    return res.get_json()


def test_audio_is_own_only_newest_first(cl):
    media(note('old', '2026-11-01 10:00:00'), 'a.m4a')
    media(note('new', '2026-12-01 10:00:00'), 'b.m4a')
    media(note('theirs', user=2), 'c.m4a')
    media(note('pic'), 'p.jpg', 'image')
    items = get(cl, type='audio')['items']
    assert [i['original_name'] for i in items] == ['b.m4a', 'a.m4a']
    assert items[0]['kind'] == 'media' and items[0]['snippet'] == 'new'
    assert items[0]['url'] == '/api/flask/uploads/' + items[0]['filename']


def test_image_includes_sketch(cl):
    n = note('x')
    media(n, 'p.jpg', 'image')
    media(n, 'sketch.png', 'sketch')
    assert len(get(cl, type='image')['items']) == 2


def test_youtube_ignores_lookalike_host(cl):
    note('https://youtu.be/abc and https://notyoutube.com/x, https://youtu.be/abc')
    assert [i['url'] for i in get(cl, type='youtube')['items']] == ['https://youtu.be/abc']
    assert [i['url'] for i in get(cl, type='links')['items']] == ['https://youtu.be/abc', 'https://notyoutube.com/x']
    assert get(cl, type='spotify') == {'items': [], 'next': None}


def test_q_matches_name_or_note_and_treats_percent_literally(cl):
    media(note('lecture'), '100%.m4a')
    media(note('other'), 'plain.m4a')
    assert [i['original_name'] for i in get(cl, type='audio', q='%')['items']] == ['100%.m4a']
    assert [i['original_name'] for i in get(cl, type='audio', q='LECT')['items']] == ['100%.m4a']
    assert get(cl, type='audio', q='_zzz')['items'] == []
    note('see https://example.com/page')
    assert len(get(cl, type='links', q='example')['items']) == 1


def _all(cl, kind):
    seen, before, pages = [], None, 0
    while True:
        page = get(cl, type=kind, **({'before': before} if before else {}))
        seen += page['items']
        pages += 1
        before = page['next']
        if not before:
            return seen, pages


def test_pages_do_not_skip_equal_timestamps(cl):
    for i in range(120):
        media(note('https://example.com/%d' % i), '%d.m4a' % i)
    for kind in ('audio', 'links'):
        seen, pages = _all(cl, kind)
        assert pages == 3 and len({i['url'] for i in seen}) == 120 == len(seen)
    assert PAGE == 50


def test_sparse_link_kind_still_fills_the_page(cl):
    note('https://youtu.be/old', '2026-01-01 10:00:00')
    for i in range(60):
        note('https://example.com/%d' % i)
    assert [i['url'] for i in get(cl, type='youtube')['items']] == ['https://youtu.be/old']


def test_bad_requests(cl):
    assert cl.get('/library?type=nope', headers=H).status_code == 400
    assert cl.get('/library?type=audio&before=junk', headers=H).status_code == 400
    assert cl.get('/library?type=audio').status_code == 401


def test_q_ignores_the_stored_folder_and_note_number(cl):
    media(note('hello'), 'song.m4a')
    assert get(cl, type='audio', q='me/')['items'] == []


def test_song_link_items_carry_the_notes_audio(cl):
    n = note('https://youtu.be/abc https://example.com/x')
    media(n, 'abc.m4a')
    media(n, 'p.jpg', 'image')
    item = get(cl, type='youtube')['items'][0]
    assert [m['filename'] for m in item['media']] == [f'me/{n}_abc.m4a']
    assert item['media'][0]['url'] == f'/api/flask/uploads/me/{n}_abc.m4a'
    assert set(item['media'][0]) == {'id', 'filename', 'media_type', 'file_size', 'url'}


def test_note_text_and_audio_are_sent_once_per_note(cl):
    n = note('https://youtu.be/a https://youtu.be/b')
    media(n, 'x.m4a')
    first, second = get(cl, type='youtube')['items']
    assert first['content'] and first['media']
    assert 'content' not in second and 'media' not in second
    assert all('content' not in i and 'media' not in i for i in get(cl, type='links')['items'])


def test_notes_without_a_timestamp_still_page(cl):
    for i in range(60):
        media(note('https://example.com/%d' % i, None), '%d.m4a' % i)
    for kind in ('audio', 'links'):
        seen, pages = _all(cl, kind)
        assert pages == 2 and len({i['url'] for i in seen}) == 60


def test_underscore_is_literal_and_links_are_own_only(cl):
    media(note('x'), 'abc')
    assert get(cl, type='audio', q='a_c')['items'] == []
    note('https://example.com/theirs', user=2)
    assert get(cl, type='links')['items'] == []
