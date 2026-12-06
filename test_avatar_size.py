"""Avatars are shown at 30-40px, but were stored and served at upload size: one
was a 1170x2532 screenshot (3.8 MB), decoded for every post on the Feed, which
made the app slow on iPhone. Uploads are now shrunk, and avatar links carry a
version so phones drop a cached full-size copy."""
import io
import os

from PIL import Image

from conftest import flask_app
from test_library import H, cl, sql  # noqa: F401 (cl is a fixture)


def _png(w, h):
    buf = io.BytesIO()
    Image.new('RGB', (w, h), (200, 30, 30)).save(buf, 'PNG')
    buf.seek(0)
    return buf


def test_uploaded_avatar_is_shrunk(cl, tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    res = cl.post('/profile/avatar', headers=H, data={'file': (_png(1170, 2532), 'shot.png', 'image/png')},
                  content_type='multipart/form-data')
    assert res.status_code == 200, res.get_json()
    with Image.open(tmp_path / 'uploads' / 'avatars' / 'me.png') as im:
        assert max(im.size) <= flask_app.AVATAR_MAX_PX
        assert min(im.size) >= 120  # still sharp in a 40px circle at 3x


def test_small_avatar_is_left_alone(cl, tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    cl.post('/profile/avatar', headers=H, data={'file': (_png(100, 100), 'a.png', 'image/png')},
            content_type='multipart/form-data')
    with Image.open(tmp_path / 'uploads' / 'avatars' / 'me.png') as im:
        assert im.size == (100, 100)


def test_avatar_links_carry_a_version(cl, tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    cl.post('/profile/avatar', headers=H, data={'file': (_png(300, 300), 'a.png', 'image/png')},
            content_type='multipart/form-data')
    url = cl.get('/profile', headers=H).get_json()['avatar_url']
    mtime = int(os.path.getmtime(tmp_path / 'uploads' / 'avatars' / 'me.png'))
    assert url == f'/api/flask/uploads/avatars/me.png?v={mtime}'
