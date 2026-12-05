import multiprocessing
import sqlite3

import pytest
from test_google_auth import cl  # noqa: F401

from shared_state import (clear_login_failures, count_guest_write, ensure_schema, login_blocked,
                          record_login_failure, release, reserve)


@pytest.fixture
def path(tmp_path):
    p = str(tmp_path / 's.db')
    c = sqlite3.connect(p)
    c.execute('PRAGMA journal_mode=WAL')
    ensure_schema(c)
    c.execute('CREATE TABLE users (username TEXT UNIQUE)')
    c.execute("INSERT INTO users VALUES ('real')")
    c.commit()
    c.close()
    return p


@pytest.fixture
def conn(path):
    c = sqlite3.connect(path, timeout=15)
    yield c
    c.close()


def test_blocks_after_8_failures_then_expires(conn):
    for _ in range(7):
        record_login_failure(conn, 'a', 1000.0)
    assert not login_blocked(conn, 'a', 1001.0)
    record_login_failure(conn, 'a', 1000.0)
    assert login_blocked(conn, 'a', 1001.0)
    assert not login_blocked(conn, 'b', 1001.0)
    assert not login_blocked(conn, 'a', 1000.0 + 601)


def test_success_clears_failures(conn):
    for _ in range(8):
        record_login_failure(conn, 'a', 1000.0)
    clear_login_failures(conn, 'a')
    assert not login_blocked(conn, 'a', 1001.0)


def test_failure_table_is_bounded(conn):
    for i in range(10050):
        record_login_failure(conn, f'u{i}', 1000.0)
    assert conn.execute('SELECT COUNT(*) FROM login_failures').fetchone()[0] <= 10000


def test_spray_cannot_lift_a_real_accounts_lock(conn):
    for _ in range(8):
        record_login_failure(conn, 'real', 1000.0)
    for i in range(10050):
        record_login_failure(conn, f'made-up-{i}', 1001.0)
    assert login_blocked(conn, 'real', 1002.0)
    assert conn.execute('SELECT COUNT(*) FROM login_failures').fetchone()[0] <= 10000


def test_init_db_waits_for_a_busy_database(monkeypatch, tmp_path):
    import app as flask_app
    seen = []
    real = sqlite3.connect

    def connect(*args, **kwargs):
        seen.append(kwargs.get('timeout'))
        return real(*args, **kwargs)

    monkeypatch.setattr(flask_app, 'DB_PATH', str(tmp_path / 'n.db'))
    monkeypatch.setattr(flask_app.sqlite3, 'connect', connect)
    flask_app.init_db()
    assert seen and all(t == 15 for t in seen)


def test_guest_write_cap(conn):
    assert [count_guest_write(conn, 'g', '2026-12-04', 2) for _ in range(3)] == [True, True, False]
    assert count_guest_write(conn, 'g', '2026-12-05', 2)


def test_release_frees_space(conn):
    first = reserve(conn, 'g', 400, 0, 500, 1000.0)
    assert first
    assert reserve(conn, 'g', 400, 0, 500, 1001.0) is None
    release(conn, first)
    assert reserve(conn, 'g', 400, 0, 500, 1002.0)


def test_used_space_counts(conn):
    assert reserve(conn, 'g', 100, 401, 500, 1000.0) is None
    assert reserve(conn, 'g', 100, 400, 500, 1000.0)


def test_dead_reservation_expires(conn):
    assert reserve(conn, 'g', 400, 0, 500, 1000.0)
    assert reserve(conn, 'g', 400, 0, 500, 1000.0 + 3601)


def _try_reserve(path, results):
    c = sqlite3.connect(path, timeout=15)
    try:
        results.put('yes' if reserve(c, 'g', 100, 0, 500, 1000.0) else 'no')
    except Exception as e:
        results.put(repr(e))
    finally:
        c.close()


def test_parallel_reservations_never_exceed_cap(path):
    results = multiprocessing.Queue()
    workers = [multiprocessing.Process(target=_try_reserve, args=(path, results)) for _ in range(8)]
    for w in workers:
        w.start()
    got = [results.get(timeout=30) for _ in workers]
    for w in workers:
        w.join()
    assert sorted(got) == ['no'] * 3 + ['yes'] * 5





def test_app_keeps_login_failures_in_the_database(cl):  # noqa: F811
    for _ in range(8):
        assert cl.post('/auth/login', json={'username': 'nobody', 'password': 'x'}).status_code == 401
    assert cl.post('/auth/login', json={'username': 'nobody', 'password': 'x'}).status_code == 429
    db = sqlite3.connect('notes.db')
    assert db.execute('SELECT COUNT(*) FROM login_failures').fetchone()[0] == 8
    db.close()
