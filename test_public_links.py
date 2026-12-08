"""Public note links (public_links.py): who can make them, what the page shows,
and that revoked or unrelated tokens reveal nothing."""
import os

from test_library import H, cl, media, note, sql  # noqa: F401 (cl is a fixture)

P = {'X-Think-Tank-Public': '1'}


def make(cl, idea):
    res = cl.post(f'/ideas/{idea}/public-link', headers=H)
    assert res.status_code == 201, res.get_json()
    return res.get_json()['link']['token']


def test_owner_creates_one_link_and_the_page_shows_text_and_media(cl, tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    idea = note('hello world https://example.com')
    # Stored as the downloader stores them: id in the filename, "Artist - Title" as the name.
    sql("INSERT INTO idea_media (idea_id, filename, original_name, media_type, file_size, created_at) "
        "VALUES (?, 'me/Artist - Song.yt-abcdefghijk.mp3', 'Artist - Song.mp3', 'audio', 3, 'now')", (idea,))
    media(idea, 'photo.jpg', 'image')
    token = make(cl, idea)
    assert len(token) == 22 and make(cl, idea) == token  # same link on a second tap

    data = cl.get(f'/public/{token}', headers=P).get_json()
    assert data['content'] == 'hello world https://example.com'
    kinds = {m['kind']: m for m in data['media']}
    assert kinds['song']['title'] == 'Song' and kinds['song']['artist'] == 'Artist'
    assert 'image' in kinds
    assert 'user' not in str(data).lower() and 'location' not in data
    assert cl.get(f'/ideas/{idea}/public-link', headers=H).get_json()['link']['views'] == 1


def test_media_is_only_served_for_the_linked_note(cl, tmp_path, monkeypatch):
    import app as A
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(A.app, 'root_path', str(tmp_path))  # production: /app, where uploads/ lives
    os.makedirs('uploads/me')
    with open('uploads/me/1_a.jpg', 'wb') as f:
        f.write(b'\xff\xd8\xff\xe0fakejpeg')
    shared = note('shared')
    private = note('private')
    sql("INSERT INTO idea_media (idea_id, filename, original_name, media_type, file_size, created_at) "
        "VALUES (?, 'me/1_a.jpg', 'a.jpg', 'image', 3, 'now')", (shared,))
    other = sql("INSERT INTO idea_media (idea_id, filename, original_name, media_type, file_size, created_at) "
                "VALUES (?, 'me/1_a.jpg', 'a.jpg', 'image', 3, 'now')", (private,))
    token = make(cl, shared)
    mine = cl.get(f'/public/{token}', headers=P).get_json()['media'][0]['id']
    served = cl.get(f'/public/{token}/media/{mine}', headers=P)
    assert served.status_code == 200 and served.mimetype == 'image/jpeg'
    assert served.headers['X-Content-Type-Options'] == 'nosniff'
    assert served.headers['Cache-Control'] == 'private, no-store'
    assert 'sandbox' in served.headers['Content-Security-Policy']
    assert mine == 0
    assert cl.get(f'/public/{token}/media/1', headers=P).status_code == 404  # the other note's file
    assert cl.get(f'/public/{token}/media/{other}', headers=P).status_code == 404


def test_revoked_deleted_and_made_up_links_are_not_found(cl):
    idea = note('soon gone')
    token = make(cl, idea)
    assert cl.delete(f'/ideas/{idea}/public-link', headers=H).status_code == 200
    assert cl.get(f'/public/{token}', headers=P).status_code == 404
    token2 = make(cl, idea)
    assert token2 != token
    sql('DELETE FROM ideas WHERE id = ?', (idea,))
    assert cl.get(f'/public/{token2}', headers=P).status_code == 404
    assert cl.get('/public/AAAAAAAAAAAAAAAAAAAAAA', headers=P).status_code == 404
    assert cl.get('/public/../ideas', headers=P).status_code == 404


def test_only_the_owner_manages_links_and_guests_can_make_them(cl, monkeypatch):
    import app as A
    theirs = note('not mine', user=2)
    assert cl.post(f'/ideas/{theirs}/public-link', headers=H).status_code == 404
    mine = note('mine')
    monkeypatch.setattr(A, '_is_guest', lambda uid: 1)
    assert cl.post(f'/ideas/{mine}/public-link', headers=H).status_code == 200
    got = cl.get(f'/ideas/{mine}/public-link', headers=H).get_json()
    assert got['allowed'] is True and got['link'] is not None


def test_public_routes_need_the_server_marker(cl):
    token = make(cl, note('x'))
    assert cl.get(f'/public/{token}').status_code == 404  # a signed-in browser via the proxy has no marker


def test_a_shared_html_file_is_still_only_a_download(cl, tmp_path, monkeypatch):
    import app as A
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(A.app, 'root_path', str(tmp_path))
    os.makedirs('uploads/me')
    with open('uploads/me/page.html', 'wb') as f:
        f.write(b'<script>alert(1)</script>')
    idea = note('a file')
    mid = sql("INSERT INTO idea_media (idea_id, filename, original_name, media_type, file_size, created_at) "
              "VALUES (?, 'me/page.html', 'page.html', 'file', 3, 'now')", (idea,))
    assert mid
    res = cl.get(f'/public/{make(cl, idea)}/media/0', headers=P)
    assert res.mimetype == 'application/octet-stream'
    assert res.headers['Content-Disposition'].startswith('attachment')


def test_thread_is_hidden_unless_the_owner_includes_it(cl):
    idea = note('the original')
    reply = sql("INSERT INTO ideas (content, timestamp, user_id, parent_id, in_thread) "
                "VALUES ('a private follow-up', '2026-12-02 10:00:00', 1, ?, 1)", (idea,))
    sql("INSERT INTO ideas (content, timestamp, user_id, parent_id, in_thread) "
        "VALUES ('a reply to the reply', '2026-12-03 10:00:00', 1, ?, 1)", (reply,))
    token = make(cl, idea)
    page = cl.get(f'/public/{token}', headers=P).get_json()
    assert page['thread'] == [] and 'follow-up' not in str(page)

    res = cl.post(f'/ideas/{idea}/public-link', json={'include_thread': True}, headers=H)
    assert res.get_json()['link'] == {**res.get_json()['link'], 'token': token, 'include_thread': True}
    thread = cl.get(f'/public/{token}', headers=P).get_json()['thread']
    assert [t['content'] for t in thread] == ['a private follow-up', 'a reply to the reply']
    assert [t['depth'] for t in thread] == [1, 2] and 'id' not in thread[0]

    cl.post(f'/ideas/{idea}/public-link', json={'include_thread': False}, headers=H)
    assert cl.get(f'/public/{token}', headers=P).get_json()['thread'] == []


def test_audio_downloads_as_mp3_with_its_own_name(cl, tmp_path, monkeypatch):
    import app as A
    import music
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(A.app, 'root_path', str(tmp_path))
    os.makedirs('uploads/me')
    with open('uploads/me/9_oct2.m4a', 'wb') as f:
        f.write(b'm4a')
    def fake(path, out):
        out.write(b'ID3mp3'); size = out.tell(); out.seek(0); return size
    monkeypatch.setattr(music, '_encode_mp3', fake)
    idea = note('voice')
    sql("INSERT INTO idea_media (idea_id, filename, original_name, media_type, file_size, created_at) "
        "VALUES (?, 'me/9_oct2.m4a', 'oct2.m4a', 'audio', 3, 'now')", (idea,))
    media(idea, 'pic.jpg', 'image')
    token = make(cl, idea)
    res = cl.get(f'/public/{token}/mp3/0', headers=P)
    assert res.status_code == 200 and res.mimetype == 'audio/mpeg' and res.data == b'ID3mp3'
    assert 'oct2.mp3' in res.headers['Content-Disposition']
    assert cl.get(f'/public/{token}/mp3/1', headers=P).status_code == 404  # not audio
    assert cl.get(f'/public/{token}/mp3/0').status_code == 404  # no server marker


def test_someone_else_can_save_a_shared_note_with_its_files(cl, tmp_path, monkeypatch):
    import app as A
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(A.app, 'root_path', str(tmp_path))
    os.makedirs('uploads/me'); os.makedirs('uploads/.covers/me')
    with open('uploads/me/5_Artist - Song.yt-abcdefghijk.mp3', 'wb') as f:
        f.write(b'song')
    with open('uploads/.covers/me/5_Artist - Song.yt-abcdefghijk.mp3.jpg', 'wb') as f:
        f.write(b'jpg')
    idea = note('listen to this')
    sql("UPDATE ideas SET media_type = 'audio', has_media = 1 WHERE id = ?", (idea,))
    sql("INSERT INTO idea_media (idea_id, filename, original_name, media_type, file_size, created_at) "
        "VALUES (?, 'me/5_Artist - Song.yt-abcdefghijk.mp3', 'Artist - Song.mp3', 'audio', 4, 'now')", (idea,))
    sql("INSERT INTO ideas (content, timestamp, user_id, parent_id, in_thread) VALUES ('private', 'now', 1, ?, 1)", (idea,))
    token = make(cl, idea)

    friend = {'X-Think-Tank-User': 'other'}
    assert cl.post(f'/public-links/{token}/save').status_code == 401
    res = cl.post(f'/public-links/{token}/save', headers=friend)
    assert res.status_code == 201
    copy = res.get_json()['id']
    rows = sql_rows("SELECT user_id, content, media_type FROM ideas WHERE id = ?", (copy,))
    assert rows == [(2, 'listen to this', 'audio')]
    (stored,) = sql_rows("SELECT filename FROM idea_media WHERE idea_id = ?", (copy,))[0]
    assert stored.startswith('other/') and open(os.path.join('uploads', stored), 'rb').read() == b'song'
    assert os.path.isfile(os.path.join('uploads/.covers', stored + '.jpg'))
    assert sql_rows("SELECT COUNT(*) FROM ideas WHERE user_id = 2")[0][0] == 1  # thread not copied
    again = cl.post(f'/public-links/{token}/save', headers=friend).get_json()
    assert again == {'id': copy, 'already': True}
    cl.delete(f'/ideas/{idea}/public-link', headers=H)
    assert cl.post(f'/public-links/AAAAAAAAAAAAAAAAAAAAAA/save', headers=friend).status_code == 404


def sql_rows(q, args=()):
    import sqlite3
    import app as A
    conn = sqlite3.connect(A.DB_PATH)
    try:
        return conn.execute(q, args).fetchall()
    finally:
        conn.close()
