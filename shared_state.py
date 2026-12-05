"""Counters that every gunicorn worker must agree on, kept in SQLite.

Every function takes an open connection (use timeout=15 so writers wait for each
other) and commits. `now` is time.time().
"""
from contextlib import contextmanager

LOGIN_MAX_FAILURES = 8
LOGIN_WINDOW_SECONDS = 600
MAX_FAILURE_ROWS = 10000           # bound the table under a username spray
RESERVATION_TTL_SECONDS = 3600     # a killed worker never releases its upload


def ensure_schema(conn) -> None:
    conn.execute('CREATE TABLE IF NOT EXISTS login_failures (username TEXT NOT NULL, at REAL NOT NULL)')
    conn.execute('CREATE INDEX IF NOT EXISTS idx_login_failures ON login_failures(username, at)')
    conn.execute('CREATE TABLE IF NOT EXISTS guest_writes ('
                 'username TEXT PRIMARY KEY, day TEXT NOT NULL, count INTEGER NOT NULL)')
    conn.execute('CREATE TABLE IF NOT EXISTS guest_reservations ('
                 'id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL, '
                 'bytes INTEGER NOT NULL, at REAL NOT NULL)')
    conn.commit()


@contextmanager
def _write(conn):
    """Take the write lock up front, so a check and its write can't interleave."""
    conn.commit()
    conn.execute('BEGIN IMMEDIATE')
    try:
        yield
    except BaseException:
        conn.rollback()
        raise
    conn.commit()


def login_blocked(conn, username: str, now: float) -> bool:
    count = conn.execute('SELECT COUNT(*) FROM login_failures WHERE username = ? AND at > ?',
                         (username, now - LOGIN_WINDOW_SECONDS)).fetchone()[0]
    return count >= LOGIN_MAX_FAILURES


def record_login_failure(conn, username: str, now: float) -> None:
    with _write(conn):
        conn.execute('DELETE FROM login_failures WHERE at <= ?', (now - LOGIN_WINDOW_SECONDS,))
        if conn.execute('SELECT COUNT(*) FROM login_failures').fetchone()[0] >= MAX_FAILURE_ROWS:
            # Drop made-up names only: a spray must not lift a real account's lock.
            conn.execute('DELETE FROM login_failures WHERE username NOT IN (SELECT username FROM users)')
        conn.execute('INSERT INTO login_failures (username, at) VALUES (?, ?)', (username, now))


def clear_login_failures(conn, username: str) -> None:
    with _write(conn):
        conn.execute('DELETE FROM login_failures WHERE username = ?', (username,))


def count_guest_write(conn, username: str, day: str, cap: int) -> bool:
    """Count one write for today. False, and not counted, once the cap is reached."""
    with _write(conn):
        row = conn.execute('SELECT day, count FROM guest_writes WHERE username = ?', (username,)).fetchone()
        count = row[1] if row and row[0] == day else 0
        if count >= cap:
            return False
        conn.execute('INSERT OR REPLACE INTO guest_writes (username, day, count) VALUES (?, ?, ?)',
                     (username, day, count + 1))
    return True


def reserve(conn, username: str, length: int, used: int, cap: int, now: float):
    """Hold space for an upload in flight. Returns a reservation id, or None if
    `used` plus everything held plus `length` would pass `cap`."""
    with _write(conn):
        conn.execute('DELETE FROM guest_reservations WHERE at <= ?', (now - RESERVATION_TTL_SECONDS,))
        held = conn.execute('SELECT COALESCE(SUM(bytes), 0) FROM guest_reservations WHERE username = ?',
                            (username,)).fetchone()[0]
        if used + held + length > cap:
            return None
        return_id = conn.execute('INSERT INTO guest_reservations (username, bytes, at) VALUES (?, ?, ?)',
                                 (username, length, now)).lastrowid
    return return_id


def release(conn, reservation_id: int) -> None:
    with _write(conn):
        conn.execute('DELETE FROM guest_reservations WHERE id = ?', (reservation_id,))
