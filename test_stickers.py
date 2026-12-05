import io
import os

import pytest
from PIL import Image

import app as flask_app
from test_library import cl, note, sql  # noqa: F401  (cl is a fixture)

ME = {'X-Think-Tank-User': 'me'}
OTHER = {'X-Think-Tank-User': 'other'}


@pytest.fixture(autouse=True)
def folder(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(flask_app, 'INTERNAL_API_KEY', 'k')
    ME['X-Internal-Key'] = OTHER['X-Internal-Key'] = 'k'


def png(size=(900, 600), box=(100, 100, 700, 500), fmt='PNG'):
    im = Image.new('RGBA', size, (0, 0, 0, 0))
    im.paste((200, 30, 30, 255), box)
    out = io.BytesIO()
    im.save(out, fmt)
    return out.getvalue()


def add(cl, data=None, headers=ME):
    return cl.post('/stickers', headers=headers, content_type='multipart/form-data',
                   data={'file': (io.BytesIO(png() if data is None else data), 's.png')})


def place(cl, idea, items, headers=ME):
    return cl.put(f'/ideas/{idea}/stickers', json={'stickers': items}, headers=headers)


def on(cl, idea, headers=ME):
    return cl.get(f'/ideas/{idea}/stickers', headers=headers)


def at(sid, **kw):
    return {'sticker_id': sid, 'x': 0.5, 'y': 0.4, 'size': 0.3, 'rotation': 15, **kw}


def share(idea, user=1):
    sql("INSERT INTO shared_feed (idea_id, user_id, shared_at) VALUES (?, ?, 'now')", (idea, user))


def test_upload_trims_shrinks_and_lists(cl):
    res = add(cl)
    assert res.status_code == 201, res.get_json()
    s = res.get_json()
    assert (s['width'], s['height']) == (512, 341)  # 600x400 of ink, margins gone
    assert [x['id'] for x in cl.get('/stickers', headers=ME).get_json()['stickers']] == [s['id']]
    assert cl.get('/stickers', headers=OTHER).get_json()['stickers'] == []
    img = cl.get(f"/stickers/{s['id']}/image", headers=ME)
    assert img.status_code == 200 and img.mimetype == 'image/webp'
    assert img.headers['X-Content-Type-Options'] == 'nosniff'


@pytest.mark.parametrize('data', [b'<svg onload=alert(1)>', b'', png(box=(0, 0, 0, 0))])
def test_rejects_what_is_not_a_visible_picture(cl, data):
    assert add(cl, data).status_code == 400


def test_signed_out_and_missing_key(cl):
    assert add(cl, headers={'X-Internal-Key': 'k'}).status_code == 401
    assert cl.get('/stickers', headers={'X-Think-Tank-User': 'me'}).status_code == 401


def test_place_replace_and_clamp(cl):
    n = note('x')
    sid = add(cl).get_json()['id']
    assert place(cl, n, [at(sid), at(sid, x=9, y=-99, size=50, rotation=725)]).status_code == 200
    a, b = on(cl, n).get_json()['stickers']
    assert (a['x'], a['y'], a['size'], a['rotation']) == (0.5, 0.4, 0.3, 15)
    assert (b['x'], b['y'], b['size'], b['rotation']) == (1, -3, 1, 5)
    assert a['url'] == f'/api/flask/stickers/{sid}/image' and a['width'] == 512
    place(cl, n, [])
    assert on(cl, n).get_json()['stickers'] == []


@pytest.mark.parametrize('bad', [{'x': 'a'}, {'x': float('nan')}, {'sticker_id': 999}, {'size': None}])
def test_bad_placement_changes_nothing(cl, bad):
    n = note('x')
    sid = add(cl).get_json()['id']
    place(cl, n, [at(sid)])
    assert place(cl, n, [at(sid), {**at(sid), **bad}]).status_code == 400
    assert len(on(cl, n).get_json()['stickers']) == 1


def test_at_most_40_on_a_note(cl):
    n = note('x')
    sid = add(cl).get_json()['id']
    assert place(cl, n, [at(sid)] * 41).status_code == 400


def test_private_until_shared_and_only_the_owner_edits(cl):
    n = note('x')
    sid = add(cl).get_json()['id']
    place(cl, n, [at(sid)])
    assert on(cl, n, OTHER).status_code == 404
    assert cl.get(f'/stickers/{sid}/image', headers=OTHER).status_code == 404
    share(n)
    assert len(on(cl, n, OTHER).get_json()['stickers']) == 1
    assert cl.get(f'/stickers/{sid}/image', headers=OTHER).status_code == 200
    assert place(cl, n, [], OTHER).status_code == 404
    assert cl.delete(f'/stickers/{sid}', headers=OTHER).status_code == 404


def test_cannot_place_someone_elses_sticker(cl):
    theirs = add(cl, headers=OTHER).get_json()['id']
    assert place(cl, note('x'), [at(theirs)]).status_code == 400


def files():
    return [f for _, _, found in os.walk('uploads') for f in found]


def test_removed_from_tray_stays_on_notes(cl):
    n = note('x')
    used, unused = add(cl).get_json()['id'], add(cl).get_json()['id']
    place(cl, n, [at(used)])
    assert cl.delete(f'/stickers/{used}', headers=ME).status_code == 200
    assert cl.delete(f'/stickers/{unused}', headers=ME).status_code == 200
    assert cl.get('/stickers', headers=ME).get_json()['stickers'] == []
    assert len(on(cl, n).get_json()['stickers']) == 1 and len(files()) == 1
    assert place(cl, n, [at(used, x=0.2)]).status_code == 200  # can still be moved
    place(cl, n, [])                                            # last use gone
    assert files() == []


def test_deleting_the_note_drops_its_stickers(cl):
    n = note('x')
    sid = add(cl).get_json()['id']
    place(cl, n, [at(sid)])
    assert cl.delete(f'/ideas/{n}', headers=ME).status_code == 200
    assert sql('UPDATE idea_stickers SET x = x') is not None
    import sqlite3
    assert sqlite3.connect(flask_app.DB_PATH).execute('SELECT COUNT(*) FROM idea_stickers').fetchone()[0] == 0


def test_tray_limit(cl, monkeypatch):
    import stickers
    monkeypatch.setattr(stickers, 'MAX_TRAY', 2)
    assert [add(cl).status_code for _ in range(3)] == [201, 201, 409]


def test_guest_pictures_count_against_their_storage(cl, monkeypatch):
    sql("INSERT INTO google_accounts (user_id, google_sub, email, linked_at, guest) VALUES (2, 's', 'g@x', 'now', 1)")
    big = png() + b'\0' * (300 * 1024)  # over the small-body limit, still allowed here
    assert add(cl, big, OTHER).status_code == 201
    monkeypatch.setattr(flask_app, 'GUEST_STORAGE_BYTES', 1000)
    assert add(cl, big, OTHER).status_code == 413
