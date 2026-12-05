"""State that must hold across several gunicorn worker processes."""
import glob
import multiprocessing
import sqlite3

import app as flask_app
from conftest import TEST_KEY
from locks import file_lock
from test_google_auth import cl  # noqa: F401


def _run(target, args, count=4):
    workers = [multiprocessing.get_context('fork').Process(target=target, args=args) for _ in range(count)]
    for w in workers:
        w.start()
    for w in workers:
        w.join(60)
    assert [w.exitcode for w in workers] == [0] * count


def _bump(path):
    for _ in range(50):
        with file_lock('t'):
            with open(path) as f:
                n = int(f.read())
            with open(path, 'w') as f:
                f.write(str(n + 1))


def test_file_lock_serialises_processes(tmp_path, monkeypatch):
    monkeypatch.setattr(flask_app, 'DB_PATH', str(tmp_path / 'notes.db'))
    counter = tmp_path / 'n'
    counter.write_text('0')
    _run(_bump, (str(counter),))
    assert counter.read_text() == '200'


def test_deleted_user_is_not_cached(cl):  # noqa: F811
    db = sqlite3.connect('notes.db')
    db.execute("INSERT INTO users (username, password_hash, created_at) VALUES ('temp', 'x', 'now')")
    db.commit()
    with flask_app.app.test_request_context(headers={'X-Think-Tank-User': 'temp', 'X-Internal-Key': TEST_KEY}):
        assert flask_app.get_user_id() is not None
        db.execute("DELETE FROM users WHERE username = 'temp'")  # as another worker would
        db.commit()
        assert flask_app.get_user_id() is None
    db.close()


def _thumb(name):
    assert flask_app._make_thumb(name, 240)


def test_concurrent_thumbnails(tmp_path, monkeypatch):
    from PIL import Image
    monkeypatch.chdir(tmp_path)
    (tmp_path / 'uploads' / 'u').mkdir(parents=True)
    Image.effect_noise((2400, 1800), 60).convert('RGB').save('uploads/u/a.jpg')
    for _ in range(5):
        _run(_thumb, ('u/a.jpg',), 6)
        path = flask_app._thumb_path('u/a.jpg', 240)
        Image.open(path).verify()
        assert glob.glob('uploads/.thumbs/**/*.tmp', recursive=True) == []
        __import__('os').remove(path)
