import sqlite3
import json
import hmac
import os
import random
import secrets
import re
import tempfile
import threading
import time
import unicodedata
import bcrypt as _bcrypt
from flask import Flask, g, request, jsonify, send_from_directory
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo
import capture_credentials
from create_users import DEFAULT_CATEGORIES
import operations
import shared_state
import stickers
from locks import file_lock

# --- Timezone Setup ---
VANCOUVER_TZ = ZoneInfo("America/Vancouver")

# --- Database Setup ---
def _ensure_search_schema(cursor):
    """Create the FTS5 index over ideas.content, keep it in sync with triggers,
    and clear embeddings left over from an abandoned earlier run.

    External-content table (`content='ideas'`): FTS5 stores only the index, not a
    second copy of the text. `prefix='2 3'` builds prefix indexes so as-you-type
    queries match on 2- and 3-character prefixes without a full scan.

    Idempotent — safe to call on every startup.
    """
    cursor.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='ideas_fts'"
    )
    if cursor.fetchone() is None:
        cursor.execute('''
            CREATE VIRTUAL TABLE ideas_fts USING fts5(
                content,
                content='ideas',
                content_rowid='id',
                prefix='2 3'
            )
        ''')
        cursor.execute('''
            CREATE TRIGGER ideas_fts_ins AFTER INSERT ON ideas BEGIN
                INSERT INTO ideas_fts(rowid, content) VALUES (new.id, new.content);
            END
        ''')
        cursor.execute('''
            CREATE TRIGGER ideas_fts_del AFTER DELETE ON ideas BEGIN
                INSERT INTO ideas_fts(ideas_fts, rowid, content)
                VALUES ('delete', old.id, old.content);
            END
        ''')
        cursor.execute('''
            CREATE TRIGGER ideas_fts_upd AFTER UPDATE ON ideas BEGIN
                INSERT INTO ideas_fts(ideas_fts, rowid, content)
                VALUES ('delete', old.id, old.content);
                INSERT INTO ideas_fts(rowid, content) VALUES (new.id, new.content);
            END
        ''')
        # Populate from the existing rows. 'rebuild' is FTS5's canonical way to
        # regenerate an external-content index from its source table.
        cursor.execute("INSERT INTO ideas_fts(ideas_fts) VALUES('rebuild')")

    # Embeddings from the abandoned earlier run are JSON text of unknown model and
    # dimensionality. Mixing dimensionalities silently corrupts cosine results, so
    # discard them (semantic search has been removed; the column is unused).
    # Naturally idempotent: after this runs, no text-typed embeddings remain.
    cursor.execute("UPDATE ideas SET embedding = NULL WHERE typeof(embedding) = 'text'")


def _ensure_tags_schema(cursor):
    """Create the tags tables and their index.

    UNIQUE(user_id, name) is what keeps tags from drifting into the duplicate
    state categories fell into — there are two categories both named 'Misc'
    because that table has no such constraint.

    ON DELETE CASCADE on both foreign keys means deleting either side clears the
    assignment rows without orphans. Note this only fires when the connection has
    PRAGMA foreign_keys=ON, which get_conn() sets.

    Idempotent — safe to call on every startup.
    """
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS tags (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            color TEXT NOT NULL DEFAULT '#71717a',
            sort_order INTEGER NOT NULL DEFAULT 0,
            user_id INTEGER NOT NULL DEFAULT 1 REFERENCES users(id),
            UNIQUE(user_id, name)
        )
    ''')
    # Composite PK rather than a surrogate id: it makes a repeated assignment a
    # no-op instead of a duplicate row, and is the covering index for
    # "which tags does this idea have".
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS idea_tags (
            idea_id INTEGER NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
            tag_id  INTEGER NOT NULL REFERENCES tags(id)  ON DELETE CASCADE,
            PRIMARY KEY (idea_id, tag_id)
        )
    ''')
    # The PK covers idea→tags; this covers the reverse, which is what
    # "filter the feed by tag" needs.
    cursor.execute(
        "CREATE INDEX IF NOT EXISTS idx_idea_tags_tag ON idea_tags(tag_id)"
    )


# The container points this into a mounted directory, so SQLite's -wal and -shm
# files sit on the host beside the database. Mounting the .db file alone left
# them inside the container.
DB_PATH = os.environ.get('DB_PATH', 'notes.db')


def init_db():
    conn = sqlite3.connect(DB_PATH, timeout=15)  # notify.py runs this beside live workers
    shared_state.ensure_schema(conn)
    cursor = conn.cursor()

    # Existing tables
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS ideas (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            content TEXT NOT NULL,
            timestamp DATETIME
        )
    ''')

    cursor.execute('''
        CREATE TABLE IF NOT EXISTS todo (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            content TEXT NOT NULL,
            size TEXT DEFAULT 'small',
            timestamp DATETIME
        )
    ''')

    cursor.execute('''
        CREATE TABLE IF NOT EXISTS completed_todo (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            content TEXT NOT NULL,
            size TEXT DEFAULT 'small',
            timestamp DATETIME,
            completed_timestamp DATETIME
        )
    ''')

    # categories: no UNIQUE on name — different users can share category names
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS categories (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            color TEXT,
            embedding TEXT,
            sort_order INTEGER NOT NULL DEFAULT 0
        )
    ''')

    cursor.execute('''
        CREATE TABLE IF NOT EXISTS idea_media (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            idea_id INTEGER NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
            filename TEXT NOT NULL,
            original_name TEXT,
            media_type TEXT NOT NULL,
            file_size INTEGER,
            created_at DATETIME NOT NULL
        )
    ''')

    # Users table
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            created_at DATETIME NOT NULL
        )
    ''')

    # Name shown on the feed and leaderboard instead of the username (which stays
    # the login name, cookie and upload folder). NULL = show the username.
    cursor.execute("PRAGMA table_info(users)")
    user_cols = [col[1] for col in cursor.fetchall()]
    for col in ("display_name", "display_name_changed_at"):
        if col not in user_cols:
            cursor.execute(f"ALTER TABLE users ADD COLUMN {col} TEXT")

    capture_credentials.ensure_schema(conn)

    # Google sign-in: which Google identity (the stable `sub`, never the email)
    # opens which account. created_account marks users who have no password.
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS google_accounts (
            user_id INTEGER PRIMARY KEY,
            google_sub TEXT NOT NULL UNIQUE,
            email TEXT NOT NULL,
            created_account INTEGER NOT NULL DEFAULT 0,
            linked_at TEXT NOT NULL,
            guest INTEGER NOT NULL DEFAULT 0,
            blocked INTEGER NOT NULL DEFAULT 0
        )
    ''')
    cursor.execute("PRAGMA table_info(google_accounts)")
    google_cols = [col[1] for col in cursor.fetchall()]
    for col in ("guest", "blocked"):
        if col not in google_cols:
            cursor.execute(f"ALTER TABLE google_accounts ADD COLUMN {col} INTEGER NOT NULL DEFAULT 0")

    # shared_feed table
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS shared_feed (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            idea_id INTEGER NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id),
            shared_at DATETIME NOT NULL,
            UNIQUE(idea_id)
        )
    ''')

    # feed_stars table: users saving/starring posts from others' feed
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS feed_stars (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL REFERENCES users(id),
            idea_id INTEGER NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
            starred_at DATETIME NOT NULL,
            UNIQUE(user_id, idea_id)
        )
    ''')

    # Mood check-ins — standalone from ideas. Nullable columns are intentional
    # placeholders for future extensions (descriptors, causes, idea linkage).
    # See docs/superpowers/specs/2026-04-18-mood-tracking-design.md.
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS moods (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            mood_value INTEGER NOT NULL,
            timestamp DATETIME NOT NULL,
            user_id INTEGER NOT NULL DEFAULT 1,
            label TEXT,
            cause TEXT,
            idea_id INTEGER REFERENCES ideas(id) ON DELETE SET NULL
        )
    ''')
    cursor.execute('''
        CREATE INDEX IF NOT EXISTS idx_moods_user_timestamp
        ON moods(user_id, timestamp DESC)
    ''')

    # Migrate ideas table: add columns if missing
    cursor.execute("PRAGMA table_info(ideas)")
    ideas_cols = [col[1] for col in cursor.fetchall()]

    if "embedding" not in ideas_cols:
        cursor.execute("ALTER TABLE ideas ADD COLUMN embedding TEXT")
    if "media_type" not in ideas_cols:
        cursor.execute("ALTER TABLE ideas ADD COLUMN media_type TEXT DEFAULT 'text'")
    if "has_media" not in ideas_cols:
        cursor.execute("ALTER TABLE ideas ADD COLUMN has_media INTEGER DEFAULT 0")
    if "category_id" not in ideas_cols:
        cursor.execute("ALTER TABLE ideas ADD COLUMN category_id INTEGER REFERENCES categories(id)")
    if "starred" not in ideas_cols:
        cursor.execute("ALTER TABLE ideas ADD COLUMN starred INTEGER NOT NULL DEFAULT 0")
    # When the note was starred, so Starred can list newest stars first (and mix
    # in feed posts by feed_stars.starred_at). NULL for stars made before this.
    if "starred_at" not in ideas_cols:
        cursor.execute("ALTER TABLE ideas ADD COLUMN starred_at DATETIME")
    if "user_id" not in ideas_cols:
        cursor.execute("ALTER TABLE ideas ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1")
    if "latitude" not in ideas_cols:
        cursor.execute("ALTER TABLE ideas ADD COLUMN latitude REAL")
    if "longitude" not in ideas_cols:
        cursor.execute("ALTER TABLE ideas ADD COLUMN longitude REAL")
    if "location_name" not in ideas_cols:
        cursor.execute("ALTER TABLE ideas ADD COLUMN location_name TEXT")
    if "client_id" not in ideas_cols:
        cursor.execute("ALTER TABLE ideas ADD COLUMN client_id TEXT")
    # One idea per (user, client_id): a capture the app retries (offline outbox,
    # lost response) can reach the server twice but is stored once. Partial index
    # so ideas without a client_id (Shortcut, MCP, old rows) are unaffected.
    # Reflection features: a note written as a reply to an older note ("reply to
    # past you" in Rewind) keeps a link to it, and a note written to a prompt
    # keeps the prompt text so it can be shown above the answer. Neither counts
    # towards word totals; both are optional and NULL for every older row.
    if "parent_id" not in ideas_cols:
        cursor.execute("ALTER TABLE ideas ADD COLUMN parent_id INTEGER")
    if "prompt" not in ideas_cols:
        cursor.execute("ALTER TABLE ideas ADD COLUMN prompt TEXT")
    # A reply written in an idea's thread lives inside that idea: it has a
    # parent_id like any reply, and is also left out of the main feed.
    if "in_thread" not in ideas_cols:
        cursor.execute("ALTER TABLE ideas ADD COLUMN in_thread INTEGER NOT NULL DEFAULT 0")
    cursor.execute(
        "CREATE INDEX IF NOT EXISTS idx_ideas_parent ON ideas(parent_id) "
        "WHERE parent_id IS NOT NULL"
    )
    # Time capsules: sealed notes that stay out of every list until their day,
    # then become ordinary notes (idea_id) dated when they were written.
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS capsules (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            content TEXT NOT NULL,
            prompt TEXT,
            created_at TEXT NOT NULL,
            unlock_on TEXT NOT NULL,
            idea_id INTEGER,
            seen INTEGER NOT NULL DEFAULT 0,
            notified INTEGER NOT NULL DEFAULT 0
        )
    ''')
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_capsules_user ON capsules(user_id, unlock_on)")
    # Per-user ntfy topic for push notifications (time capsules, daily nudge).
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS notify_settings (
            user_id INTEGER PRIMARY KEY,
            topic TEXT,
            remind INTEGER NOT NULL DEFAULT 1,
            last_reminded TEXT
        )
    ''')
    cursor.execute("PRAGMA table_info(notify_settings)")
    if "remind_hour" not in [col[1] for col in cursor.fetchall()]:
        # Fixed local hour (0-23, Vancouver) for the daily nudge; NULL = usual writing hour.
        cursor.execute("ALTER TABLE notify_settings ADD COLUMN remind_hour INTEGER")
    cursor.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_ideas_user_client_id "
        "ON ideas(user_id, client_id) WHERE client_id IS NOT NULL"
    )

    _ensure_search_schema(cursor)
    _ensure_tags_schema(cursor)

    # Migrate categories table
    cursor.execute("PRAGMA table_info(categories)")
    cat_cols = [col[1] for col in cursor.fetchall()]
    if "user_id" not in cat_cols:
        cursor.execute("ALTER TABLE categories ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1")

    # Migrate todo tables (existing pattern)
    cursor.execute("PRAGMA table_info(todo)")
    todo_cols = [col[1] for col in cursor.fetchall()]
    if "size" not in todo_cols:
        cursor.execute("ALTER TABLE todo ADD COLUMN size TEXT DEFAULT 'small'")

    cursor.execute("PRAGMA table_info(completed_todo)")
    completed_cols = [col[1] for col in cursor.fetchall()]
    if "size" not in completed_cols:
        cursor.execute("ALTER TABLE completed_todo ADD COLUMN size TEXT DEFAULT 'small'")
    if "completed_timestamp" not in completed_cols:
        cursor.execute("ALTER TABLE completed_todo ADD COLUMN completed_timestamp DATETIME")

    # Migrate users table: add avatar_filename if missing
    cursor.execute("PRAGMA table_info(users)")
    user_cols = [r[1] for r in cursor.fetchall()]
    if "avatar_filename" not in user_cols:
        cursor.execute("ALTER TABLE users ADD COLUMN avatar_filename TEXT")

    # Enable WAL mode for better concurrent read performance (persists in the DB file)
    conn.commit()  # the journal mode can't change inside a transaction (new databases)
    cursor.execute("PRAGMA journal_mode=WAL")
    cursor.execute("PRAGMA wal_autocheckpoint=1000")

    # Hot-path index for the paginated feed query (WHERE user_id = ? ORDER BY timestamp DESC).
    # Keeps cursor-paginated reads O(log n) regardless of history size.
    cursor.execute(
        "CREATE INDEX IF NOT EXISTS idx_ideas_user_timestamp ON ideas(user_id, timestamp DESC)"
    )
    # Supporting indexes for feed JOINs — without these SQLite scans shared_feed/idea_media
    # on every page load of list_ideas.
    cursor.execute(
        "CREATE INDEX IF NOT EXISTS idx_shared_feed_idea ON shared_feed(idea_id)"
    )
    cursor.execute(
        "CREATE INDEX IF NOT EXISTS idx_idea_media_idea ON idea_media(idea_id)"
    )

    # Daily AI summaries — one row per (user, date). Cached forever so each day
    # only ever costs one LLM call; regeneration is explicit via ?force=1.
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS daily_summaries (
            user_id INTEGER NOT NULL REFERENCES users(id),
            date TEXT NOT NULL,
            content TEXT NOT NULL,
            idea_count INTEGER NOT NULL,
            model TEXT,
            created_at DATETIME NOT NULL,
            PRIMARY KEY (user_id, date)
        )
    ''')

    stickers.ensure_schema(cursor)
    operations.ensure_youtube_schema(cursor)
    operations.ensure_publication_schema(cursor)

    # NOTE: Default category seeding removed — handled per-user by create_users.py

    conn.commit()
    conn.close()


# --- Flask App ---
init_db()
app = Flask(__name__)



def get_conn():
    """Return a SQLite connection with performance-optimised settings."""
    conn = sqlite3.connect(DB_PATH, timeout=15)  # several workers: wait for a writer
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA cache_size=-16000")   # 16MB page cache per connection
    conn.execute("PRAGMA temp_store=MEMORY")   # temp tables in RAM
    conn.execute("PRAGMA foreign_keys=ON")
    _links.register(conn)  # tt_has_link() for links.link_sql()
    return conn


def get_user_id():
    """Resolve the verified capture credential or the internal proxy identity."""
    if g.get('capture_identity') is not None:
        return g.capture_identity[0]
    if not _has_internal_key():
        return None
    username = request.headers.get('X-Think-Tank-User', '').strip().lower()
    if not username:
        return None
    conn = get_conn()
    cursor = conn.cursor()
    cursor.execute('SELECT id FROM users WHERE username = ?', (username,))
    row = cursor.fetchone()
    conn.close()
    if row is not None:
        g.operations_actor = row[0]
        return row[0]
    return None


# --- Internal key gate ---
INTERNAL_API_KEY = os.environ.get('INTERNAL_API_KEY', '')

_CAPTURE_PATHS = frozenset({'/add_note', '/ideas', '/upload'})
_LEGACY_TODO_PATHS = frozenset({'/add_todo', '/list_todos', '/complete_todo', '/delete_todo'})


def _has_internal_key() -> bool:
    provided = request.headers.get('X-Internal-Key', '')
    return bool(INTERNAL_API_KEY) and hmac.compare_digest(
        provided.encode(), INTERNAL_API_KEY.encode()
    )


@app.before_request
def _require_internal_key():
    if request.endpoint is None:  # unknown path: let Flask answer 404 (health probes rely on it)
        return None
    if _has_internal_key():
        # These tables are global and only available to internal services.
        if request.path in _LEGACY_TODO_PATHS and 'X-Think-Tank-User' in request.headers:
            return jsonify({'error': 'Not found'}), 404
        return None
    authorization = request.headers.get('Authorization')
    if authorization and request.method == 'POST' and request.path in _CAPTURE_PATHS:
        conn = get_conn()
        try:
            identity = capture_credentials.capture_identity(conn, authorization)
        finally:
            conn.close()
        if identity is not None:
            g.capture_identity = identity
            return None
    return jsonify({'error': 'Unauthorized'}), 401


operations.register(app, DB_PATH, INTERNAL_API_KEY, _has_internal_key, current_user=get_user_id)


def _category_belongs_to(cursor, user_id: int, category_id) -> bool:
    """True when category_id is None or one of this user's own categories."""
    if category_id is None:
        return True
    cursor.execute(
        'SELECT 1 FROM categories WHERE id = ? AND user_id = ?', (category_id, user_id)
    )
    return cursor.fetchone() is not None


# --- Auth ---

# Failed logins and guest counters live in the database (shared_state.py), so
# every gunicorn worker sees the same numbers.
def _shared(fn, *args):
    conn = sqlite3.connect(DB_PATH, timeout=15)
    try:
        return fn(conn, *args)
    finally:
        conn.close()


@app.route('/auth/login', methods=['POST'])
def login():
    data = request.get_json() or {}
    username = (data.get('username') or '').strip().lower()
    password = (data.get('password') or '')

    if not username or not password:
        return jsonify({'error': 'Missing username or password'}), 400

    if _shared(shared_state.login_blocked, username, time.time()):
        return jsonify({'error': 'Too many attempts. Try again in a few minutes.'}), 429

    conn = get_conn()
    cursor = conn.cursor()
    cursor.execute('SELECT id, password_hash FROM users WHERE username = ?', (username,))
    row = cursor.fetchone()
    conn.close()

    if not row:
        _shared(shared_state.record_login_failure, username, time.time())
        return jsonify({'error': 'Invalid credentials'}), 401

    user_id, password_hash = row
    if not _bcrypt.checkpw(password.encode(), password_hash.encode()):
        _shared(shared_state.record_login_failure, username, time.time())
        return jsonify({'error': 'Invalid credentials'}), 401

    _shared(shared_state.clear_login_failures, username)

    return jsonify({'username': username, 'user_id': user_id}), 200


# --- Guests (open Google sign-up) ---
# Anyone who signs themselves up is a "guest". Members (created on the server or
# invited) and guests never see each other's shared posts, media or avatars, and
# guests are capped so a stranger can't fill the disk.

GUEST_FILE_BYTES = 100 * 1024 * 1024
GUEST_STORAGE_BYTES = 500 * 1024 * 1024
GUEST_AVATAR_BYTES = 100 * 1024 * 1024
GUEST_BODY_BYTES = 200 * 1024
GUEST_WRITES_PER_DAY = 1000
GUESTS_PER_DAY = 10
DEFAULT_MAX_GUESTS = 50
_LEGACY_SHARED_PATHS = frozenset({'/add_note', '/add_todo', '/list_todos', '/complete_todo', '/delete_todo'})


def _guest_sql(column: str) -> str:
    """SQL for "is the user in `column` a guest" (0 or 1)."""
    return f'COALESCE((SELECT guest FROM google_accounts WHERE user_id = {column}), 0)'


def _guest_flags(where: str, value):
    """(guest, blocked) for one user, matched by `where` (u.id or u.username)."""
    conn = get_conn()
    try:
        row = conn.execute(
            f'SELECT g.guest, g.blocked FROM google_accounts g JOIN users u ON u.id = g.user_id WHERE {where} = ?',
            (value,)).fetchone()
    except sqlite3.OperationalError as e:
        if 'no such table' not in str(e):  # older test schemas; init_db always creates it
            raise
        row = None
    finally:
        conn.close()
    return (bool(row[0]), bool(row[1])) if row else (False, False)


def _is_guest(user_id) -> int:
    return int(_guest_flags('u.id', user_id)[0])


def _disk_used(username: str) -> int:
    total = 0
    for root in (os.path.join('uploads', username), os.path.join('uploads', '.thumbs', '240', username),
                 os.path.join('uploads', '.thumbs', '1080', username)):
        for folder, _, files in os.walk(root):
            for f in files:
                try:
                    total += os.path.getsize(os.path.join(folder, f))
                except OSError:
                    pass
    return total


@app.before_request
def _limit_guests():
    identity = g.get('capture_identity')
    username = identity[1] if identity else request.headers.get('X-Think-Tank-User', '').strip().lower()
    if not username or request.endpoint is None:
        return None
    guest, blocked = _guest_flags('u.username', username)
    if blocked:
        return jsonify({'error': 'This account is blocked'}), 403
    if not guest:
        return None
    if request.path in _LEGACY_SHARED_PATHS:
        return jsonify({'error': 'Not found'}), 404
    if request.method in ('GET', 'HEAD', 'OPTIONS'):
        return None
    today = datetime.now(VANCOUVER_TZ).date().isoformat()
    if not _shared(shared_state.count_guest_write, username, today, GUEST_WRITES_PER_DAY):
        return jsonify({'error': 'Daily limit reached. Try again tomorrow.'}), 429
    length = request.content_length
    if length is None and request.headers.get('Transfer-Encoding'):
        return jsonify({'error': 'Content-Length required'}), 411
    length = length or 0
    limit = {'/upload': GUEST_FILE_BYTES, '/profile/avatar': GUEST_AVATAR_BYTES}.get(request.path, GUEST_BODY_BYTES)
    if request.path == '/stickers':
        limit = stickers.MAX_BYTES
    if length > limit:
        return jsonify({'error': 'Too large'}), 413
    if request.path in ('/upload', '/stickers'):
        held = _shared(shared_state.reserve, username, length, _disk_used(username),
                       GUEST_STORAGE_BYTES, time.time())
        if held is None:
            return jsonify({'error': 'Storage limit reached'}), 413
        g.reserved = held
    return None


@app.teardown_request
def _release_guest_upload(_exc):
    reserved = g.pop('reserved', None)
    if reserved:
        _shared(shared_state.release, reserved)


# --- Google sign-in ---
# The Next.js server does the OAuth exchange and passes the verified identity
# here. These routes require X-Auth-Server, which the browser-facing /api/flask
# proxy never forwards, so a signed-in user can't submit an identity of their own.

def _google_identity():
    """(sub, email) from the request body, or None unless Google verified the email."""
    data = request.get_json(silent=True) or {}
    sub = str(data.get('sub') or '').strip()
    email = str(data.get('email') or '').strip().lower()
    if not sub or '@' not in email or data.get('email_verified') is not True:
        return None
    return sub, email


def _invited(email: str) -> bool:
    allowed = os.environ.get('GOOGLE_ALLOWED_EMAILS', '')
    return email in {e.strip().lower() for e in allowed.split(',') if e.strip()}


def _free_username(cursor, email: str) -> str:
    # Letters, digits and _ only: usernames go into cookies and upload paths.
    base = re.sub(r'[^a-z0-9_]', '', email.split('@')[0])[:24] or 'user'
    if base in ('avatars', 'thumbs'):
        base = 'user'
    name, n = base, 1
    while cursor.execute('SELECT 1 FROM users WHERE username = ? OR lower(display_name) = ?',
                         (name, name)).fetchone():
        n += 1
        name = f'{base}{n}'
    return name




@app.before_request
def _require_auth_server():
    if request.path.startswith('/auth/google/') and request.headers.get('X-Auth-Server') != '1':
        return jsonify({'error': 'Not found'}), 404
    return None


@app.route('/auth/google/login', methods=['POST'])
def google_login():
    identity = _google_identity()
    if identity is None:
        return jsonify({'error': 'Google did not verify this email'}), 403
    sub, email = identity
    with file_lock("google"):
        conn = get_conn()
        try:
            cursor = conn.cursor()
            row = cursor.execute(
                'SELECT u.username, g.blocked FROM google_accounts g JOIN users u ON u.id = g.user_id '
                'WHERE g.google_sub = ?', (sub,)).fetchone()
            if row and row[1]:
                return jsonify({'error': 'This account is blocked'}), 403
            if row:
                return jsonify({'username': row[0], 'created': False}), 200
            # An email already linked under another identity is never matched by address.
            taken = cursor.execute('SELECT 1 FROM google_accounts WHERE email = ?', (email,)).fetchone()
            invited = _invited(email)
            if taken or not (invited or os.environ.get('GOOGLE_SIGNUP', '').strip().lower() == 'open'):
                return jsonify({'error': 'This Google account is not linked or invited'}), 403
            if not invited:
                total = cursor.execute('SELECT COUNT(*) FROM google_accounts WHERE guest = 1').fetchone()[0]
                since = (datetime.now(timezone.utc) - timedelta(days=1)).strftime('%Y-%m-%d %H:%M:%S')
                recent = cursor.execute(
                    'SELECT COUNT(*) FROM google_accounts WHERE guest = 1 AND linked_at > ?', (since,)).fetchone()[0]
                max_guests = int(os.environ.get('GOOGLE_MAX_GUESTS') or DEFAULT_MAX_GUESTS)
                if total >= max_guests or recent >= GUESTS_PER_DAY:
                    return jsonify({'error': 'Sign-ups are full for now'}), 429
            username = _free_username(cursor, email)
            now = datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
            # A random password nobody knows: the account is Google-only.
            unusable = _bcrypt.hashpw(secrets.token_urlsafe(48).encode(), _bcrypt.gensalt()).decode()
            cursor.execute('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)',
                           (username, unusable, now))
            user_id = cursor.lastrowid
            cursor.executemany(
                'INSERT INTO categories (name, color, sort_order, user_id) VALUES (?, ?, ?, ?)',
                [(name, color, order, user_id) for name, color, order in DEFAULT_CATEGORIES])
            cursor.execute(
                'INSERT INTO google_accounts (user_id, google_sub, email, created_account, linked_at, guest) '
                'VALUES (?, ?, ?, 1, ?, ?)', (user_id, sub, email, now, int(not invited)))
            conn.commit()
            return jsonify({'username': username, 'created': True}), 200
        finally:
            conn.close()


def _drop_empty_guest(conn, guest_id: int, claimant_id: int) -> bool:
    """A member who tapped "Continue with Google" before connecting it gets a
    stray guest account. Remove it, if it holds nothing, so they can link."""
    if _is_guest(claimant_id):
        return False
    row = conn.execute('SELECT u.username FROM google_accounts g JOIN users u ON u.id = g.user_id '
                       'WHERE g.user_id = ? AND g.guest = 1 AND g.blocked = 0', (guest_id,)).fetchone()
    if not row:
        return False
    for table in ('ideas', 'moods', 'capsules', 'stickers'):
        if conn.execute(f'SELECT 1 FROM {table} WHERE user_id = ? LIMIT 1', (guest_id,)).fetchone():
            return False
    conn.execute('DELETE FROM google_accounts WHERE user_id = ?', (guest_id,))
    conn.execute('DELETE FROM categories WHERE user_id = ?', (guest_id,))
    conn.execute('DELETE FROM users WHERE id = ?', (guest_id,))
    return True


@app.route('/auth/google/link', methods=['POST'])
def google_link():
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    identity = _google_identity()
    if identity is None:
        return jsonify({'error': 'Google did not verify this email'}), 403
    sub, email = identity
    with file_lock("google"):
        conn = get_conn()
        try:
            owner = conn.execute('SELECT user_id FROM google_accounts WHERE google_sub = ?', (sub,)).fetchone()
            if owner and owner[0] != user_id and not _drop_empty_guest(conn, owner[0], user_id):
                return jsonify({'error': 'That Google account is linked to someone else'}), 409
            now = datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
            conn.execute(
                'INSERT INTO google_accounts (user_id, google_sub, email, linked_at) VALUES (?, ?, ?, ?) '
                'ON CONFLICT(user_id) DO UPDATE SET google_sub = excluded.google_sub, '
                'email = excluded.email, linked_at = excluded.linked_at',
                (user_id, sub, email, now))
            conn.commit()
            return jsonify({'email': email}), 200
        finally:
            conn.close()


@app.route('/auth/google/status', methods=['GET'])
def google_status():
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    conn = get_conn()
    row = conn.execute('SELECT email, created_account FROM google_accounts WHERE user_id = ?',
                       (user_id,)).fetchone()
    conn.close()
    return jsonify({'email': row[0] if row else None, 'can_unlink': bool(row) and not row[1]}), 200


@app.route('/auth/google/link', methods=['DELETE'])
def google_unlink():
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    conn = get_conn()
    try:
        row = conn.execute('SELECT created_account FROM google_accounts WHERE user_id = ?', (user_id,)).fetchone()
        if row and row[0]:
            return jsonify({'error': 'Google is the only way into this account'}), 400
        conn.execute('DELETE FROM google_accounts WHERE user_id = ?', (user_id,))
        conn.commit()
        return jsonify({'email': None}), 200
    finally:
        conn.close()


# --- Legacy endpoints (iOS Shortcut / todo) ---

@app.route('/add_note', methods=['POST'])
def add_note():
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    data = request.get_json()
    content = data.get('content')

    if not content:
        return jsonify({'error': 'Content is required.'}), 400

    conn = get_conn()
    cursor = conn.cursor()
    vancouver_time = datetime.now(VANCOUVER_TZ).strftime("%Y-%m-%d %H:%M:%S")
    cursor.execute(
        'INSERT INTO ideas (content, timestamp, user_id) VALUES (?, ?, ?)',
        (content, vancouver_time, user_id),
    )
    idea_id = cursor.lastrowid
    conn.commit()
    conn.close()

    return jsonify({'message': 'Note added successfully.', 'id': idea_id}), 201


@app.route('/add_todo', methods=['POST'])
def add_todo():
    data = request.get_json()
    content = data.get('content')
    size = data.get('size', 'small')

    if not content:
        return jsonify({'error': 'Content is required.'}), 400

    if size not in ('tiny', 'small', 'big', 'project'):
        size = 'small'

    conn = get_conn()
    cursor = conn.cursor()
    vancouver_time = datetime.now(VANCOUVER_TZ).strftime("%Y-%m-%d %H:%M:%S")
    cursor.execute(
        'INSERT INTO todo (content, size, timestamp) VALUES (?, ?, ?)',
        (content, size, vancouver_time)
    )
    conn.commit()
    conn.close()

    return jsonify({'message': 'To-Do item added successfully.'}), 201


@app.route('/list_todos', methods=['GET'])
def list_todos():
    conn = get_conn()
    cursor = conn.cursor()
    cursor.execute('SELECT id, content, size, timestamp FROM todo')
    rows = cursor.fetchall()
    conn.close()

    now = datetime.now(VANCOUVER_TZ)
    todos = []
    for id, content, size, timestamp in rows:
        try:
            created = datetime.strptime(timestamp, "%Y-%m-%d %H:%M:%S").replace(tzinfo=VANCOUVER_TZ)
            days_old = (now - created).days
        except Exception:
            days_old = 0
        todos.append({
            'id': id,
            'content': content,
            'size': size or 'small',
            'days_old': days_old,
        })

    size_weight = {'project': 4, 'big': 3, 'small': 2, 'tiny': 1}
    todos.sort(key=lambda t: (t['days_old'], size_weight.get(t['size'], 2)), reverse=True)

    return jsonify(todos), 200


@app.route('/complete_todo', methods=['POST'])
def complete_todo():
    data = request.get_json()
    todo_id = data.get('id')

    if not todo_id:
        return jsonify({'error': 'id is required.'}), 400

    conn = get_conn()
    cursor = conn.cursor()

    cursor.execute('SELECT id, content, size, timestamp FROM todo WHERE id = ?', (todo_id,))
    row = cursor.fetchone()

    if not row:
        conn.close()
        return jsonify({'error': 'Task not found.'}), 404

    id, content, size, timestamp = row
    completed_timestamp = datetime.now(VANCOUVER_TZ).strftime("%Y-%m-%d %H:%M:%S")

    cursor.execute(
        'INSERT INTO completed_todo (id, content, size, timestamp, completed_timestamp) VALUES (?, ?, ?, ?, ?)',
        (id, content, size or 'small', timestamp, completed_timestamp)
    )
    cursor.execute('DELETE FROM todo WHERE id = ?', (todo_id,))
    conn.commit()
    conn.close()

    return jsonify({'message': f'Task "{content}" completed.'}), 200


@app.route('/delete_todo', methods=['POST'])
def delete_todo():
    data = request.get_json()
    todo_id = data.get('id')

    if not todo_id:
        return jsonify({'error': 'id is required.'}), 400

    conn = get_conn()
    cursor = conn.cursor()
    cursor.execute('DELETE FROM todo WHERE id = ?', (todo_id,))
    conn.commit()
    conn.close()

    return jsonify({'message': 'Task deleted.'}), 200


# --- Ideas API ---

ALLOWED_MIME_PREFIXES = ('image/', 'video/', 'audio/')
# Documents are stored as media_type 'file' and only ever served as a download
# (see _send_upload), never shown inside the app. Decided by extension, so a
# client can't relabel one as an image to get it rendered.
DOCUMENT_EXTS = frozenset({
    'pdf', 'md', 'markdown', 'txt', 'rtf', 'csv', 'tsv', 'json',
    'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp',
    'pages', 'numbers', 'key', 'epub', 'zip', '7z',
})
# The slim Python image doesn't know these, which made m4a (every voice memo)
# go out as application/octet-stream.
import mimetypes as _mimetypes  # noqa: E402
for _ext, _type in (('.m4a', 'audio/mp4'), ('.flac', 'audio/flac'), ('.wav', 'audio/wav'),
                    ('.ogg', 'audio/ogg'), ('.aif', 'audio/aiff'), ('.aiff', 'audio/aiff')):
    _mimetypes.add_type(_type, _ext)


import covers as _covers  # noqa: E402  album covers on audio
import wav_fix as _wav_fix  # noqa: E402  float WAVs -> 16-bit PCM (Safari)
import links as _links  # noqa: E402  one rule for "this note has a link"


def _extension(filename: str) -> str:
    return filename.rsplit('.', 1)[-1].lower() if '.' in filename else ''


# Photos, video and audio must have one of these extensions, and are served
# with the type listed here: never the type the uploader claimed, and never one
# guessed from an arbitrary name (evil.html labelled image/png would otherwise
# go out as text/html on the app's own origin). SVG is left out on purpose: it
# can carry script. Anything not listed is only ever served as a download.
MEDIA_TYPES = {
    'image': {'jpg': 'image/jpeg', 'jpeg': 'image/jpeg', 'png': 'image/png', 'webp': 'image/webp',
              'gif': 'image/gif', 'heic': 'image/heic', 'heif': 'image/heif'},
    'video': {'mp4': 'video/mp4', 'm4v': 'video/mp4', 'mov': 'video/quicktime', 'webm': 'video/webm'},
    'audio': {'m4a': 'audio/mp4', 'mp4': 'audio/mp4', 'mp3': 'audio/mpeg', 'aac': 'audio/aac',
              'wav': 'audio/wav', 'flac': 'audio/flac', 'ogg': 'audio/ogg', 'opus': 'audio/ogg',
              'webm': 'audio/webm', 'aif': 'audio/aiff', 'aiff': 'audio/aiff'},
}


MAX_FILE_SIZE = 500 * 1024 * 1024  # 500MB

app.config['MAX_CONTENT_LENGTH'] = MAX_FILE_SIZE


def sanitize_filename(name):
    """Strip path separators and special chars, keep alphanumeric, hyphens, underscores, dots."""
    name = os.path.basename(name)
    name = re.sub(r'[^\w\-.]', '_', name)
    return name


# --- HEIC/HEIF (iPhone photos) ---
# Only Safari can display HEIC, and Pillow can't read it without the pillow-heif
# plugin, so HEIC uploads are converted to JPEG on arrival. The JPEG is what the
# app stores and serves; the original HEIC is kept next to it on disk untouched.
_HEIC_EXTS = ('.heic', '.heif')
_HEIC_TYPES = ('image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence')

try:
    import pillow_heif
    pillow_heif.register_heif_opener()
    HEIC_SUPPORTED = True
except ImportError:  # pragma: no cover - the Docker image always has it
    HEIC_SUPPORTED = False


def is_heic(filename, content_type=''):
    return (content_type or '').lower() in _HEIC_TYPES or (filename or '').lower().endswith(_HEIC_EXTS)


def convert_heic_to_jpeg(src, dest):
    """Write a JPEG copy of a HEIC/HEIF file. Rotation is baked into the pixels;
    the colour profile and the rest of the EXIF (date taken, GPS) are carried over."""
    from PIL import Image, ImageOps

    with Image.open(src) as im:
        icc = im.info.get('icc_profile')
        out = ImageOps.exif_transpose(im)  # drops the orientation tag it just applied
        exif = out.info.get('exif') or im.info.get('exif')
        if out.mode != 'RGB':
            out = out.convert('RGB')
        kwargs = {'quality': 90, 'optimize': True}
        if icc:
            kwargs['icc_profile'] = icc
        if exif:
            kwargs['exif'] = exif
        tmp = dest + '.tmp'
        out.save(tmp, 'JPEG', **kwargs)
        os.replace(tmp, dest)


@app.route('/ideas', methods=['GET'])
def list_ideas():
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    try:
        # Cursor pagination: `before` is the timestamp of the last idea from the prior page.
        # Response payload stays constant-size regardless of total history length.
        before = request.args.get('before')
        try:
            limit = int(request.args.get('limit', 50))
        except (TypeError, ValueError):
            limit = 50
        limit = max(1, min(limit, 200))

        # Optional inclusive date range for the feed's range picker. Timestamps are
        # stored as local 'YYYY-MM-DD HH:MM:SS' strings, so bounding with the first
        # and last second of the day is a plain string comparison that still uses
        # idx_ideas_user_timestamp.
        date_from = request.args.get('from', '').strip()
        date_to = request.args.get('to', '').strip()
        for value in (date_from, date_to):
            if value and not re.match(r'^\d{4}-\d{2}-\d{2}$', value):
                return jsonify({'error': 'Invalid date.'}), 400
        if date_from and date_to and date_from > date_to:
            return jsonify({'error': 'Invalid date range.'}), 400

        # Tag filter for the search screen's browse mode. An unparseable or
        # unknown id yields an empty page rather than an error — a stale filter
        # in the client should read as "nothing here", not as a failure.
        try:
            tag_id = int(request.args['tag_id']) if 'tag_id' in request.args else None
        except (TypeError, ValueError):
            tag_id = None

        # Build the filter once instead of branching into near-identical queries.
        # `range_*` is the user + date scope, reused for the total count; the
        # cursor is layered on top of it for the page query only.
        range_where = ['i.user_id = ?']
        range_params = [user_id]
        links_only = request.args.get('links') == '1'
        if tag_id is None and not links_only:
            # Thread replies live inside their idea. A tag or the Links filter
            # (Search) finds them too, like text search does.
            range_where.append('i.in_thread = 0')
        if links_only:
            range_where.append(_links.link_sql('i'))
        if tag_id is not None:
            # EXISTS rather than JOIN: no risk of duplicate rows, and it uses
            # idx_idea_tags_tag directly.
            range_where.append(
                'EXISTS (SELECT 1 FROM idea_tags it WHERE it.idea_id = i.id AND it.tag_id = ?)'
            )
            range_params.append(tag_id)
        if date_from:
            range_where.append('i.timestamp >= ?')
            range_params.append(f'{date_from} 00:00:00')
        if date_to:
            range_where.append('i.timestamp <= ?')
            range_params.append(f'{date_to} 23:59:59')

        # The cursor narrows *within* the range rather than replacing it, so
        # paginating a range can never surface rows from outside it.
        where, params = list(range_where), list(range_params)
        if before:
            where.append('i.timestamp < ?')
            params.append(before)
        where_sql = ' AND '.join(where)

        conn = get_conn()
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()

        cursor.execute(f'''
            SELECT i.id, i.content, i.timestamp, i.media_type, i.has_media, i.starred, i.category_id,
                   i.latitude, i.longitude, i.location_name, i.parent_id, i.prompt,
                   c.name as category_name, c.color as category_color,
                   u.username as owner_username,
                   CASE WHEN sf.id IS NOT NULL THEN 1 ELSE 0 END as is_shared
            FROM ideas i
            LEFT JOIN categories c ON i.category_id = c.id
            LEFT JOIN users u ON i.user_id = u.id
            LEFT JOIN shared_feed sf ON sf.idea_id = i.id
            WHERE {where_sql}
            ORDER BY i.timestamp DESC, i.id DESC
            LIMIT ?
        ''', (*params, limit))
        ideas_rows = cursor.fetchall()

        # Only fetch media for the ideas we're actually returning — avoids scanning
        # the full media table on every page.
        idea_ids = [row['id'] for row in ideas_rows]
        media_by_idea = {}
        if idea_ids:
            placeholders = ','.join('?' * len(idea_ids))
            cursor.execute(
                f'SELECT id, idea_id, filename, original_name, media_type, file_size FROM idea_media WHERE idea_id IN ({placeholders})',
                idea_ids
            )
            for m in cursor.fetchall():
                media_by_idea.setdefault(m['idea_id'], []).append({
                    'id': m['id'],
                    'filename': m['filename'],
                    **_covers.fields(m['filename'], m['media_type']),
                    'media_type': m['media_type'],
                    'file_size': m['file_size'],
                    'url': f"/api/flask/uploads/{m['filename']}"
                })

        tags_by_idea = _tags_for_ideas(cursor, idea_ids)
        thread_sizes = _thread_sizes(cursor, idea_ids)
        ideas = [
            {
                **_serialize_idea(
                    row,
                    media_by_idea.get(row['id'], []),
                    tags_by_idea.get(row['id'], []),
                ),
                'reply_count': thread_sizes.get(row['id'], 0),
            }
            for row in ideas_rows
        ]

        # next_before cursor = timestamp of the last row returned, or null if this is the tail.
        next_before = ideas[-1]['timestamp'] if len(ideas) == limit else None

        # Only computed for the first page — later pages reuse the client's copy.
        # Scoped to the active range so the feed can show "N ideas in this range".
        total = None
        if not before:
            cursor.execute(
                f"SELECT COUNT(*) FROM ideas i WHERE {' AND '.join(range_where)}",
                tuple(range_params),
            )
            total = cursor.fetchone()[0]

        conn.close()
        return jsonify({'ideas': ideas, 'next_before': next_before, 'total': total}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


def _fts_query(q: str) -> str:
    """Turn raw user input into a safe FTS5 MATCH expression.

    Every token is stripped to word characters and wrapped in double quotes so
    FTS5 operators the user typed (*, ", ^, :, parens, AND/OR/NOT/NEAR) are
    treated as literal text rather than syntax — a bare `"` would otherwise be a
    500. The final token gets a `*` suffix so an in-progress word still matches.
    Returns '' when nothing searchable survives; callers must treat that as
    "no results", not as an error.
    """
    tokens = [re.sub(r'[^\w]', '', t, flags=re.UNICODE) for t in q.split()]
    tokens = [t for t in tokens if t]
    if not tokens:
        return ''
    parts = [f'"{t}"' for t in tokens[:-1]]
    parts.append(f'"{tokens[-1]}"*')
    return ' AND '.join(parts)


def _tags_for_ideas(cursor, idea_ids: list[int]) -> dict[int, list[dict]]:
    """Fetch tags for a page of ideas in one query.

    Returns idea_id → list of tag dicts in sort_order. Ideas with no tags are
    simply absent; callers use `.get(id, [])`. One query per page rather than
    per idea — the same shape as the media fetch above it in each endpoint.
    """
    if not idea_ids:
        return {}
    placeholders = ','.join('?' * len(idea_ids))
    cursor.execute(f'''
        SELECT it.idea_id, t.id, t.name, t.color
        FROM idea_tags it
        JOIN tags t ON t.id = it.tag_id
        WHERE it.idea_id IN ({placeholders})
        ORDER BY t.sort_order, t.id
    ''', idea_ids)
    out: dict[int, list[dict]] = {}
    for row in cursor.fetchall():
        out.setdefault(row['idea_id'], []).append({
            'id': row['id'],
            'name': row['name'],
            'color': row['color'],
        })
    return out


def _serialize_idea(row, media: list[dict], tags: list[dict]) -> dict:
    """The canonical Idea shape, shared by every endpoint that returns ideas.

    Before this existed the same block was copy-pasted across eight endpoints,
    so adding one field meant eight identical edits. `row` must carry the
    ideas columns plus owner_username and is_shared.

    The category join is optional: /ideas/on-this-day builds its rows from a
    window-function CTE and never joins categories, so a row without
    category_id simply serializes with category = None.

    `tags` is always a list — never None — so no consumer needs a null guard.
    """
    idea = {
        'id': row['id'],
        'content': row['content'],
        'timestamp': row['timestamp'],
        'media_type': row['media_type'] or 'text',
        'has_media': bool(row['has_media']),
        'starred': bool(row['starred']),
        'owner_username': row['owner_username'],
        'is_shared': bool(row['is_shared']),
        'category': None,
        'media': media,
        'tags': tags,
        'latitude': row['latitude'],
        'longitude': row['longitude'],
        'location_name': row['location_name'],
    }
    keys = row.keys()
    # Only some queries select these; absent means "not a reply / no prompt".
    idea['parent_id'] = row['parent_id'] if 'parent_id' in keys else None
    idea['prompt'] = row['prompt'] if 'prompt' in keys else None
    if 'category_id' in keys and row['category_id']:
        idea['category'] = {
            'id': row['category_id'],
            'name': row['category_name'],
            'color': row['category_color'],
        }
    return idea


@app.route('/ideas/search', methods=['GET'])
def search_ideas_text():
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    try:
        match_expr = _fts_query(request.args.get('q', ''))
        if not match_expr:
            return jsonify({'ideas': [], 'total': 0}), 200

        try:
            limit = int(request.args.get('limit', 50))
        except (TypeError, ValueError):
            limit = 50
        limit = max(1, min(limit, 100))

        try:
            tag_id = int(request.args['tag_id']) if 'tag_id' in request.args else None
        except (TypeError, ValueError):
            tag_id = None

        # Appended to both the page query and the count so `total` reflects what
        # the user is actually looking at.
        tag_clause = ''
        tag_params: tuple = ()
        if tag_id is not None:
            tag_clause = (
                ' AND EXISTS (SELECT 1 FROM idea_tags it '
                'WHERE it.idea_id = i.id AND it.tag_id = ?)'
            )
            tag_params = (tag_id,)
        if request.args.get('links') == '1':
            tag_clause += ' AND ' + _links.link_sql('i')  # Search's Links filter

        conn = get_conn()
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()

        # bm25() returns more-negative scores for better matches, so plain ASC
        # ordering puts the tightest match first.
        cursor.execute(f'''
            SELECT i.id, i.content, i.timestamp, i.media_type, i.has_media, i.starred,
                   i.category_id, i.latitude, i.longitude, i.location_name, i.parent_id, i.prompt,
                   c.name as category_name, c.color as category_color,
                   u.username as owner_username,
                   CASE WHEN sf.id IS NOT NULL THEN 1 ELSE 0 END as is_shared
            FROM ideas_fts
            JOIN ideas i ON i.id = ideas_fts.rowid
            LEFT JOIN categories c ON i.category_id = c.id
            LEFT JOIN users u ON i.user_id = u.id
            LEFT JOIN shared_feed sf ON sf.idea_id = i.id
            WHERE ideas_fts MATCH ? AND i.user_id = ?{tag_clause}
            ORDER BY bm25(ideas_fts)
            LIMIT ?
        ''', (match_expr, user_id, *tag_params, limit))
        ideas_rows = cursor.fetchall()

        idea_ids = [row['id'] for row in ideas_rows]
        media_by_idea = {}
        if idea_ids:
            placeholders = ','.join('?' * len(idea_ids))
            cursor.execute(
                f'SELECT id, idea_id, filename, original_name, media_type, file_size '
                f'FROM idea_media WHERE idea_id IN ({placeholders})',
                idea_ids
            )
            for m in cursor.fetchall():
                media_by_idea.setdefault(m['idea_id'], []).append({
                    'id': m['id'],
                    'filename': m['filename'],
                    **_covers.fields(m['filename'], m['media_type']),
                    'media_type': m['media_type'],
                    'file_size': m['file_size'],
                    'url': f"/api/flask/uploads/{m['filename']}"
                })

        tags_by_idea = _tags_for_ideas(cursor, idea_ids)
        ideas = [
            _serialize_idea(
                row,
                media_by_idea.get(row['id'], []),
                tags_by_idea.get(row['id'], []),
            )
            for row in ideas_rows
        ]

        # Written as IN (subquery) on purpose. As a plain JOIN the planner walks
        # every one of the user's ideas and probes the FTS index per row
        # (80 ms for a rare word, 1.7 s for a one-letter prefix); this form runs
        # the FTS match once and takes ~2 ms.
        cursor.execute(
            f'SELECT COUNT(*) FROM ideas i WHERE i.user_id = ? '
            f'AND i.id IN (SELECT rowid FROM ideas_fts WHERE ideas_fts MATCH ?){tag_clause}',
            (user_id, match_expr, *tag_params),
        )
        total = cursor.fetchone()[0]

        conn.close()
        return jsonify({'ideas': ideas, 'total': total}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/ideas/day-counts', methods=['GET'])
def ideas_day_counts():
    """Per-day idea counts across the user's whole history, for the feed's range
    picker to render density dots.

    Returned for all history in one response rather than per visible month: the
    map is ~4KB at 200+ active days, so fetching it once makes month navigation
    in the calendar instant and request-free. Days with no ideas are omitted
    rather than sent as zeroes.
    """
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401

    conn = get_conn()
    cursor = conn.cursor()
    cursor.execute('''
        SELECT substr(timestamp, 1, 10) AS day, COUNT(*) AS n
        FROM ideas
        WHERE user_id = ? AND in_thread = 0
        GROUP BY day
    ''', (user_id,))
    counts = {row[0]: row[1] for row in cursor.fetchall()}
    conn.close()
    return jsonify({'counts': counts}), 200


@app.route('/ideas/by-date', methods=['GET'])
def ideas_by_date():
    """Return all ideas (with media) for a single Vancouver-date, used by the
    Recap tab to expand a given day without pulling the whole feed."""
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    date_str = request.args.get('date', '').strip()
    if not re.match(r'^\d{4}-\d{2}-\d{2}$', date_str):
        return jsonify({'error': 'Invalid date.'}), 400

    conn = get_conn()
    conn.row_factory = sqlite3.Row
    cursor = conn.cursor()
    cursor.execute('''
        SELECT i.id, i.content, i.timestamp, i.media_type, i.has_media, i.starred, i.category_id,
               i.latitude, i.longitude, i.location_name, i.parent_id, i.prompt,
               c.name as category_name, c.color as category_color,
               u.username as owner_username,
               CASE WHEN sf.id IS NOT NULL THEN 1 ELSE 0 END as is_shared
        FROM ideas i
        LEFT JOIN categories c ON i.category_id = c.id
        LEFT JOIN users u ON i.user_id = u.id
        LEFT JOIN shared_feed sf ON sf.idea_id = i.id
        WHERE i.user_id = ? AND i.timestamp LIKE ?
        ORDER BY i.timestamp ASC
    ''', (user_id, f'{date_str}%'))
    rows = cursor.fetchall()
    idea_ids = [r['id'] for r in rows]
    media_by_idea = {}
    if idea_ids:
        placeholders = ','.join('?' * len(idea_ids))
        cursor.execute(
            f'SELECT id, idea_id, filename, original_name, media_type, file_size FROM idea_media WHERE idea_id IN ({placeholders})',
            idea_ids,
        )
        for m in cursor.fetchall():
            media_by_idea.setdefault(m['idea_id'], []).append({
                'id': m['id'],
                'filename': m['filename'],
                **_covers.fields(m['filename'], m['media_type']),
                'media_type': m['media_type'],
                'file_size': m['file_size'],
                'url': f"/api/flask/uploads/{m['filename']}",
            })
    tags_by_idea = _tags_for_ideas(cursor, idea_ids)
    ideas = [
        _serialize_idea(
            row,
            media_by_idea.get(row['id'], []),
            tags_by_idea.get(row['id'], []),
        )
        for row in rows
    ]
    conn.close()
    return jsonify({'ideas': ideas}), 200


@app.route('/ideas/random', methods=['GET'])
def random_idea():
    """One random idea older than exclude_hours (default 24). Picked server-side so
    Flashback draws from the user's ENTIRE history, not just whatever the paginated
    feed happens to have loaded."""
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    try:
        try:
            exclude_hours = int(request.args.get('exclude_hours', 24))
        except (TypeError, ValueError):
            exclude_hours = 24

        conn = get_conn()
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()
        # Avoid `ORDER BY RANDOM()` — it scans + sorts the whole table. Instead
        # count the eligible rows and pick a random offset; with the index on
        # (user_id, timestamp) this is effectively two indexed lookups.
        cursor.execute(
            """
            SELECT COUNT(*) FROM ideas
            WHERE user_id = ? AND timestamp < datetime('now', ?) AND in_thread = 0
            """,
            (user_id, f'-{exclude_hours} hours'),
        )
        total = cursor.fetchone()[0]
        if not total:
            conn.close()
            return jsonify({'idea': None}), 200
        offset = random.randint(0, total - 1)
        cursor.execute(
            """
            SELECT i.id, i.content, i.timestamp, i.media_type, i.has_media, i.starred,
                   i.latitude, i.longitude, i.location_name, i.parent_id, i.prompt,
                   u.username as owner_username,
                   CASE WHEN sf.id IS NOT NULL THEN 1 ELSE 0 END as is_shared
            FROM ideas i
            LEFT JOIN users u ON i.user_id = u.id
            LEFT JOIN shared_feed sf ON sf.idea_id = i.id
            WHERE i.user_id = ?
              AND i.timestamp < datetime('now', ?)
              AND i.in_thread = 0
            ORDER BY i.timestamp
            LIMIT 1 OFFSET ?
            """,
            (user_id, f'-{exclude_hours} hours', offset),
        )
        row = cursor.fetchone()
        if not row:
            conn.close()
            return jsonify({'idea': None}), 200

        cursor.execute(
            'SELECT id, filename, media_type, file_size FROM idea_media WHERE idea_id = ?',
            (row['id'],),
        )
        media = [
            {
                'id': m['id'],
                'filename': m['filename'],
                **_covers.fields(m['filename'], m['media_type']),
                'media_type': m['media_type'],
                'file_size': m['file_size'],
                'url': f"/api/flask/uploads/{m['filename']}",
            }
            for m in cursor.fetchall()
        ]
        tags = _tags_for_ideas(cursor, [row['id']]).get(row['id'], [])
        conn.close()
        return jsonify({'idea': _serialize_idea(row, media, tags)}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/ideas/on-this-day', methods=['GET'])
def on_this_day():
    """Flashback ideas: exact month+day matches from prior years, plus one random
    idea from each prior week-ago bucket (same day-of-week, up to 52 weeks back).
    Server-side so Flashback reaches across the user's entire history regardless
    of pagination."""
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    try:
        conn = get_conn()
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()

        # 1) Exact month+day matches from prior years
        cursor.execute(
            """
            SELECT i.id, i.content, i.timestamp, i.media_type, i.has_media, i.starred,
                   i.latitude, i.longitude, i.location_name, i.parent_id, i.prompt,
                   u.username as owner_username,
                   CASE WHEN sf.id IS NOT NULL THEN 1 ELSE 0 END as is_shared
            FROM ideas i
            LEFT JOIN users u ON i.user_id = u.id
            LEFT JOIN shared_feed sf ON sf.idea_id = i.id
            WHERE i.user_id = ?
              AND strftime('%m-%d', i.timestamp) = strftime('%m-%d', 'now', 'localtime')
              AND date(i.timestamp) != date('now', 'localtime')
              AND i.in_thread = 0
            ORDER BY i.timestamp DESC
            LIMIT 20
            """,
            (user_id,),
        )
        rows = list(cursor.fetchall())
        seen_ids = {r['id'] for r in rows}

        # 2) One random idea per prior week bucket (1..52 weeks ago) —
        #    matches the old client-side getFlashbackIdeas behavior.
        cursor.execute(
            """
            WITH ranked AS (
                SELECT i.id, i.content, i.timestamp, i.media_type, i.has_media, i.starred,
                       i.latitude, i.longitude, i.location_name, i.parent_id, i.prompt,
                       u.username as owner_username,
                       CASE WHEN sf.id IS NOT NULL THEN 1 ELSE 0 END as is_shared,
                       CAST((julianday(date('now', 'localtime'))
                             - julianday(date(i.timestamp, 'localtime'))) / 7 AS INTEGER) AS weeks_ago,
                       ROW_NUMBER() OVER (
                           PARTITION BY CAST((julianday(date('now', 'localtime'))
                                              - julianday(date(i.timestamp, 'localtime'))) / 7 AS INTEGER)
                           ORDER BY RANDOM()
                       ) AS rn
                FROM ideas i
                LEFT JOIN users u ON i.user_id = u.id
                LEFT JOIN shared_feed sf ON sf.idea_id = i.id
                WHERE i.user_id = ?
                  AND date(i.timestamp, 'localtime') < date('now', 'localtime', '-6 days')
                  AND i.in_thread = 0
            )
            SELECT * FROM ranked
            WHERE rn = 1 AND weeks_ago BETWEEN 1 AND 52
            ORDER BY weeks_ago ASC
            """,
            (user_id,),
        )
        for r in cursor.fetchall():
            if r['id'] in seen_ids:
                continue
            seen_ids.add(r['id'])
            rows.append(r)

        ids = [r['id'] for r in rows]
        media_by_idea: dict[int, list] = {}
        if ids:
            placeholders = ','.join('?' * len(ids))
            cursor.execute(
                f'SELECT id, idea_id, filename, media_type, file_size FROM idea_media WHERE idea_id IN ({placeholders})',
                ids,
            )
            for m in cursor.fetchall():
                media_by_idea.setdefault(m['idea_id'], []).append({
                    'id': m['id'],
                    'filename': m['filename'],
                    **_covers.fields(m['filename'], m['media_type']),
                    'media_type': m['media_type'],
                    'file_size': m['file_size'],
                    'url': f"/api/flask/uploads/{m['filename']}",
                })

        # These queries don't join categories, so every idea here serializes
        # with category = None — the same as the hand-built dict this replaced.
        tags_by_idea = _tags_for_ideas(cursor, ids)
        ideas = [
            _serialize_idea(
                r,
                media_by_idea.get(r['id'], []),
                tags_by_idea.get(r['id'], []),
            )
            for r in rows
        ]
        conn.close()
        return jsonify({'ideas': ideas}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/ideas/starred', methods=['GET'])
def starred_ideas():
    """Every starred idea for the user, regardless of pagination. Starred lists
    are typically small (<100) so we return the full set in one response."""
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    try:
        conn = get_conn()
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT i.id, i.content, i.timestamp, i.media_type, i.has_media, i.starred, i.category_id,
                   i.latitude, i.longitude, i.location_name, i.parent_id, i.prompt,
                   c.name as category_name, c.color as category_color,
                   u.username as owner_username, i.starred_at,
                   CASE WHEN sf.id IS NOT NULL THEN 1 ELSE 0 END as is_shared
            FROM ideas i
            LEFT JOIN categories c ON i.category_id = c.id
            LEFT JOIN users u ON i.user_id = u.id
            LEFT JOIN shared_feed sf ON sf.idea_id = i.id
            WHERE i.user_id = ? AND i.starred = 1
            ORDER BY COALESCE(i.starred_at, i.timestamp) DESC
            """,
            (user_id,),
        )
        rows = cursor.fetchall()

        ids = [r['id'] for r in rows]
        media_by_idea: dict[int, list] = {}
        if ids:
            placeholders = ','.join('?' * len(ids))
            cursor.execute(
                f'SELECT id, idea_id, filename, media_type, file_size FROM idea_media WHERE idea_id IN ({placeholders})',
                ids,
            )
            for m in cursor.fetchall():
                media_by_idea.setdefault(m['idea_id'], []).append({
                    'id': m['id'],
                    'filename': m['filename'],
                    **_covers.fields(m['filename'], m['media_type']),
                    'media_type': m['media_type'],
                    'file_size': m['file_size'],
                    'url': f"/api/flask/uploads/{m['filename']}",
                })

        # The query already filters on i.starred = 1, so the serializer's
        # bool(row['starred']) is True for every row here.
        tags_by_idea = _tags_for_ideas(cursor, ids)
        ideas = [
            _serialize_idea(
                row,
                media_by_idea.get(row['id'], []),
                tags_by_idea.get(row['id'], []),
            )
            for row in rows
        ]
        for idea, row in zip(ideas, rows):
            idea['starred_at'] = row['starred_at']

        conn.close()
        return jsonify({'ideas': ideas}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/ideas/stats-data', methods=['GET'])
def stats_data():
    """Lightweight rows for every idea the user owns — just what StatsView needs
    to compute totals, streaks, heatmaps, and burst sessions. No media, no joins."""
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    try:
        conn = get_conn()
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT id, content, timestamp, media_type
            FROM ideas
            WHERE user_id = ?
            ORDER BY timestamp DESC
            """,
            (user_id,),
        )
        ideas = [
            {
                'id': r['id'],
                'content': r['content'] or '',
                'timestamp': r['timestamp'],
                'media_type': r['media_type'] or 'text',
            }
            for r in cursor.fetchall()
        ]
        conn.close()
        return jsonify({'ideas': ideas}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


# --- Reflection: Rewind feed, reply threads, stats, monthly wrapped ---
# Everything below is computed in Python over the user's own rows. At a few
# thousand ideas that is a few milliseconds, and it means the phone receives
# small aggregates instead of the full text of every note (what /ideas/stats-data
# used to send for the stats screen).

WEEKLY_GOAL_DAYS = 3  # a week "counts" for the weekly streak with 3+ writing days


def _word_count(text) -> int:
    return len(text.split()) if text else 0


def _fetch_ideas_by_ids(cursor, user_id, ids):
    """Full serialized ideas for `ids` (owned by user_id), keyed by id."""
    if not ids:
        return {}
    placeholders = ','.join('?' * len(ids))
    cursor.execute(
        f"""
        SELECT i.id, i.content, i.timestamp, i.media_type, i.has_media, i.starred,
               i.latitude, i.longitude, i.location_name, i.parent_id, i.prompt,
               u.username as owner_username,
               CASE WHEN sf.id IS NOT NULL THEN 1 ELSE 0 END as is_shared
        FROM ideas i
        LEFT JOIN users u ON i.user_id = u.id
        LEFT JOIN shared_feed sf ON sf.idea_id = i.id
        WHERE i.user_id = ? AND i.id IN ({placeholders})
        """,
        [user_id, *ids],
    )
    rows = cursor.fetchall()
    found = [r['id'] for r in rows]
    media_by_idea: dict[int, list] = {}
    if found:
        ph = ','.join('?' * len(found))
        cursor.execute(
            f'SELECT id, idea_id, filename, media_type, file_size FROM idea_media WHERE idea_id IN ({ph})',
            found,
        )
        for m in cursor.fetchall():
            media_by_idea.setdefault(m['idea_id'], []).append({
                'id': m['id'],
                'filename': m['filename'],
                **_covers.fields(m['filename'], m['media_type']),
                'media_type': m['media_type'],
                'file_size': m['file_size'],
                'url': f"/api/flask/uploads/{m['filename']}",
            })
    tags_by_idea = _tags_for_ideas(cursor, found)
    return {
        r['id']: _serialize_idea(r, media_by_idea.get(r['id'], []), tags_by_idea.get(r['id'], []))
        for r in rows
    }


def _reply_counts(cursor, ids):
    if not ids:
        return {}
    ph = ','.join('?' * len(ids))
    cursor.execute(
        f'SELECT parent_id, COUNT(*) FROM ideas WHERE parent_id IN ({ph}) GROUP BY parent_id',
        list(ids),
    )
    return {r[0]: r[1] for r in cursor.fetchall()}


def _thread_sizes(cursor, ids):
    """Replies at any depth under each of `ids`. Ids with none are absent."""
    if not ids:
        return {}
    ph = ','.join('?' * len(ids))
    cursor.execute(
        f"""
        WITH RECURSIVE t(root, id) AS (
            SELECT parent_id, id FROM ideas WHERE parent_id IN ({ph})
            UNION
            SELECT t.root, i.id FROM ideas i JOIN t ON i.parent_id = t.id
            WHERE i.parent_id IS NOT NULL
        )
        SELECT root, COUNT(*) FROM t GROUP BY root
        """,
        list(ids),
    )
    return {r[0]: r[1] for r in cursor.fetchall()}


@app.route('/ideas/<int:idea_id>/thread', methods=['GET'])
def idea_thread(idea_id):
    """The note this one replied to (if any) and every reply under it, at any
    depth, oldest first. The client builds the tree from each parent_id."""
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    conn = get_conn()
    conn.row_factory = sqlite3.Row
    cursor = conn.cursor()
    cursor.execute('SELECT parent_id FROM ideas WHERE id = ? AND user_id = ?', (idea_id, user_id))
    row = cursor.fetchone()
    if row is None:
        conn.close()
        return jsonify({'error': 'Not found'}), 404
    cursor.execute(
        """
        WITH RECURSIVE t(id) AS (
            SELECT id FROM ideas WHERE parent_id = ? AND user_id = ?
            UNION
            SELECT i.id FROM ideas i JOIN t ON i.parent_id = t.id
            WHERE i.parent_id IS NOT NULL AND i.user_id = ?
        )
        SELECT i.id FROM ideas i JOIN t ON t.id = i.id
        WHERE i.id != ? ORDER BY i.timestamp, i.id
        """,
        (idea_id, user_id, user_id, idea_id),
    )
    reply_ids = [r[0] for r in cursor.fetchall()]
    want = reply_ids + ([row['parent_id']] if row['parent_id'] else [])
    by_id = _fetch_ideas_by_ids(cursor, user_id, want)
    conn.close()
    return jsonify({
        'parent': by_id.get(row['parent_id']) if row['parent_id'] else None,
        'replies': [by_id[i] for i in reply_ids if i in by_id],
    }), 200


REWIND_ANCHORS = [  # (months ago, label) — the "on this day" slots at the top of Rewind
    (1, '1 month ago today'),
    (3, '3 months ago today'),
    (6, '6 months ago today'),
    (12, '1 year ago today'),
    (24, '2 years ago today'),
]


def _months_ago(d, n):
    """Same calendar day n months before d, clamped to the month's last day."""
    import calendar
    y, m = divmod(d.year * 12 + d.month - 1 - n, 12)
    return date(y, m + 1, min(d.day, calendar.monthrange(y, m + 1)[1]))


@app.route('/ideas/rewind', methods=['GET'])
def ideas_rewind():
    """A batch of old notes for the Rewind feed.

    The first batch includes one note from exactly 1/3/6/12/24 months ago (a
    random one of those, falling back to the nearest day within 3) and fills the
    rest with random notes from the whole history, shuffled. The client excludes
    notes it showed recently, so reopening doesn't replay the same cards. Later batches are random, skipping ids the client says it has seen.

    Cost: one indexed scan of (id, date) for the user — ints and short strings,
    about 2k rows — then a fetch of only the `limit` chosen rows.
    """
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    try:
        limit = max(1, min(int(request.args.get('limit', 8)), 20))
    except (TypeError, ValueError):
        limit = 8
    seen = set()
    for part in (request.args.get('exclude') or '').split(',')[:500]:
        if part.isdigit():
            seen.add(int(part))
    first = request.args.get('first') == '1'

    today = datetime.now(VANCOUVER_TZ).date()
    cutoff = (today - timedelta(days=3)).isoformat()

    conn = get_conn()
    conn.row_factory = sqlite3.Row
    cursor = conn.cursor()
    cursor.execute(
        """
        SELECT id, substr(timestamp, 1, 10) AS day FROM ideas
        WHERE user_id = ? AND timestamp < ? AND in_thread = 0
          AND (TRIM(COALESCE(content, '')) != '' OR has_media = 1)
        """,
        (user_id, cutoff),
    )
    pool = [(r['id'], r['day']) for r in cursor.fetchall() if r['id'] not in seen]

    picks: list[tuple[int, str]] = []  # (id, reason label or '')
    capsule_of: dict[int, int] = {}  # idea id -> capsule id, for "seen" tracking
    if first:
        open_due_capsules(conn, user_id)
        for c in cursor.execute(
            'SELECT id, idea_id, created_at FROM capsules '
            'WHERE user_id = ? AND idea_id IS NOT NULL AND seen = 0 ORDER BY unlock_on',
            (user_id,),
        ).fetchall():
            if c['idea_id'] in seen:
                continue
            picks.append((c['idea_id'], f"Time capsule · sealed {_pretty_date(c['created_at'])}"))
            capsule_of[c['idea_id']] = c['id']
    if first and pool:
        by_day: dict[str, list[int]] = {}
        for i, d in pool:
            by_day.setdefault(d, []).append(i)
        # At most one "N months ago" note per batch, from a random anchor: with
        # one per anchor, the same handful of notes filled most of every batch
        # all day long.
        anchors = []
        for months_ago, label in REWIND_ANCHORS:
            target = _months_ago(today, months_ago)
            for delta in (0, -1, 1, -2, 2, -3, 3):
                cands = [c for c in by_day.get((target + timedelta(days=delta)).isoformat(), [])
                         if c not in capsule_of]
                if cands:
                    lbl = label if delta == 0 else label.replace(' today', '')
                    anchors.append((random.choice(cands), lbl))
                    break
        if anchors:
            picks.append(random.choice(anchors))
    chosen = {i for i, _ in picks}
    rest = [i for i, _ in pool if i not in chosen]
    for i in random.sample(rest, min(len(rest), max(0, limit - len(picks)))):
        picks.append((i, ''))

    # Shuffle so the first card differs every time; the "on this day" notes are
    # still in the batch, just not always first. Unread capsules stay on top.
    lead = [p for p in picks if p[0] in capsule_of]
    rest_picks = [p for p in picks if p[0] not in capsule_of]
    random.shuffle(rest_picks)
    picks = lead + rest_picks

    ids = [i for i, _ in picks]
    by_id = _fetch_ideas_by_ids(cursor, user_id, ids)
    replies = _reply_counts(cursor, ids)
    conn.close()
    items = [
        {'idea': by_id[i], 'reason': lbl, 'reply_count': replies.get(i, 0),
         **({'capsule_id': capsule_of[i]} if i in capsule_of else {})}
        for i, lbl in picks if i in by_id
    ]
    return jsonify({'items': items, 'exhausted': len(pool) <= len(items)}), 200


def _week_start(d):
    return d - timedelta(days=d.weekday())  # Monday


def _longest_run(sorted_days):
    best = run = 0
    prev = None
    for d in sorted_days:
        run = run + 1 if prev is not None and (d - prev).days == 1 else 1
        best = max(best, run)
        prev = d
    return best


def _load_user_rows(cursor, user_id, where='', params=()):
    cursor.execute(
        f"""
        SELECT id, content, timestamp, media_type, starred, parent_id, prompt
        FROM ideas WHERE user_id = ? {where}
        ORDER BY timestamp
        """,
        (user_id, *params),
    )
    return cursor.fetchall()


@app.route('/stats/overview', methods=['GET'])
def stats_overview():
    """All numbers the stats screen shows, computed server-side.

    `days` maps every active date to [ideas, words] for the heatmap (one entry per
    active day, ~10 KB for a year of daily use) — the only per-day data sent.
    """
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    conn = get_conn()
    conn.row_factory = sqlite3.Row
    cursor = conn.cursor()
    rows = _load_user_rows(cursor, user_id)
    conn.close()
    if not rows:
        return jsonify({'empty': True}), 200

    today = datetime.now(VANCOUVER_TZ).date()
    days: dict[str, list[int]] = {}
    months: dict[str, int] = {}
    dow = [0] * 7          # Monday = 0
    hours = [0] * 24
    day_hour = [[0] * 24 for _ in range(7)]
    types: dict[str, int] = {}
    total_words = 0
    replies = prompts = 0
    stamps = []
    for r in rows:
        ts = r['timestamp']
        day = ts[:10]
        try:
            dt = datetime.fromisoformat(ts[:19])  # several times faster than strptime
        except ValueError:
            dt = datetime.fromisoformat(day)
        w = _word_count(r['content'])
        total_words += w
        cell = days.setdefault(day, [0, 0])
        cell[0] += 1
        cell[1] += w
        months[day[:7]] = months.get(day[:7], 0) + 1
        dow[dt.weekday()] += 1
        hours[dt.hour] += 1
        day_hour[dt.weekday()][dt.hour] += 1
        t = r['media_type'] or 'text'
        types[t] = types.get(t, 0) + 1
        replies += 1 if r['parent_id'] else 0
        prompts += 1 if r['prompt'] else 0
        stamps.append(dt)

    active = sorted(date.fromisoformat(d) for d in days)
    active_set = set(active)

    # Daily streak: counts back from today, or from yesterday if today is empty.
    streak = 0
    cur = today if today in active_set else today - timedelta(days=1)
    while cur in active_set:
        streak += 1
        cur -= timedelta(days=1)

    # Weekly streak: consecutive weeks with WEEKLY_GOAL_DAYS+ writing days. This
    # week only adds to it once it qualifies; until then it can't break it.
    week_days: dict = {}
    for d in active:
        week_days.setdefault(_week_start(d), set()).add(d)
    this_week = _week_start(today)
    this_week_days = sorted(week_days.get(this_week, set()))
    wk_streak = 1 if len(this_week_days) >= WEEKLY_GOAL_DAYS else 0
    wk = this_week - timedelta(days=7)
    while len(week_days.get(wk, ())) >= WEEKLY_GOAL_DAYS:
        wk_streak += 1
        wk -= timedelta(days=7)
    longest_wk = run = 0
    first_week = _week_start(active[0])
    wk = first_week
    while wk <= this_week:
        run = run + 1 if len(week_days.get(wk, ())) >= WEEKLY_GOAL_DAYS else 0
        longest_wk = max(longest_wk, run)
        wk += timedelta(days=7)
    total_weeks = (this_week - first_week).days // 7 + 1
    good_weeks = sum(1 for s in week_days.values() if len(s) >= WEEKLY_GOAL_DAYS)

    # Bursts: 3+ ideas with gaps of at most 30 minutes.
    bursts = max_burst = burst_ideas = 0
    start = 0
    for i in range(1, len(stamps) + 1):
        if i == len(stamps) or (stamps[i] - stamps[i - 1]).total_seconds() > 1800:
            n = i - start
            if n >= 3:
                bursts += 1
                burst_ideas += n
                max_burst = max(max_burst, n)
            start = i

    last_week = this_week - timedelta(days=7)
    this_count = sum(days[d.isoformat()][0] for d in active if d >= this_week)
    last_count = sum(days[d.isoformat()][0] for d in active if last_week <= d < this_week)
    first_day = active[0]
    span = max(1, (today - first_day).days)
    best_month = max(months.items(), key=lambda kv: kv[1])

    return jsonify({
        'empty': False,
        'today': today.isoformat(),
        'total': len(rows),
        'total_words': total_words,
        'since': first_day.isoformat(),
        'active_days': len(active),
        'avg_per_day': round(len(rows) / span, 1),
        'streak': streak,
        'longest_streak': _longest_run(active),
        'weekly': {
            'goal': WEEKLY_GOAL_DAYS,
            'streak': wk_streak,
            'longest': longest_wk,
            'this_week_days': [d.isoformat() for d in this_week_days],
            'week_start': this_week.isoformat(),
            'good_weeks': good_weeks,
            'total_weeks': total_weeks,
        },
        'this_week': this_count,
        'last_week': last_count,
        'days': days,
        'dow': dow,
        'hours': hours,
        'day_hour': day_hour,
        'types': types,
        'best_month': {'month': best_month[0], 'count': best_month[1]},
        'bursts': {'count': bursts, 'max': max_burst,
                   'avg': round(burst_ideas / bursts, 1) if bursts else 0},
        'replies': replies,
        'prompts_answered': prompts,
    }), 200


def _month_bounds(month: str):
    y, m = map(int, month.split('-'))
    start = date(y, m, 1)
    end = date(y + (m == 12), m % 12 + 1, 1)
    return start, end


def _snippet(text, n=280):
    text = (text or '').strip()
    return text if len(text) <= n else text[:n].rsplit(' ', 1)[0] + '…'


@app.route('/stats/wrapped', methods=['GET'])
def stats_wrapped():
    """A month in review: ?month=YYYY-MM (default: last month in the first week
    of a month, otherwise this month so far). Also lists the months available."""
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    today = datetime.now(VANCOUVER_TZ).date()
    month = request.args.get('month', '')
    if not re.match(r'^\d{4}-(0[1-9]|1[0-2])$', month):
        ref = today.replace(day=1) - timedelta(days=1) if today.day <= 7 else today
        month = ref.strftime('%Y-%m')
    start, end = _month_bounds(month)
    prev_start = (start - timedelta(days=1)).replace(day=1)

    conn = get_conn()
    conn.row_factory = sqlite3.Row
    cursor = conn.cursor()
    cursor.execute(
        "SELECT DISTINCT substr(timestamp, 1, 7) FROM ideas WHERE user_id = ? ORDER BY 1 DESC",
        (user_id,),
    )
    available = [r[0] for r in cursor.fetchall()]
    rows = _load_user_rows(cursor, user_id, 'AND timestamp >= ? AND timestamp < ?',
                           (prev_start.isoformat(), end.isoformat()))
    cur_rows = [r for r in rows if r['timestamp'] >= start.isoformat()]
    prev_rows = [r for r in rows if r['timestamp'] < start.isoformat()]

    mood = None
    cursor.execute(
        "SELECT mood_value, label FROM moods WHERE user_id = ? AND timestamp >= ? AND timestamp < ?",
        (user_id, start.isoformat(), end.isoformat()),
    )
    mrows = cursor.fetchall()
    if mrows:
        labels: dict[str, int] = {}
        for m in mrows:
            if m['label']:
                labels[m['label']] = labels.get(m['label'], 0) + 1
        avg = sum(m['mood_value'] for m in mrows) / len(mrows)
        mood = {
            'count': len(mrows),
            'average': round(avg, 1),
            'average_label': MOOD_LABELS[max(1, min(7, round(avg)))],
            'top_label': max(labels.items(), key=lambda kv: kv[1])[0] if labels else None,
        }

    ids = [r['id'] for r in cur_rows]
    top_tags = []
    if ids:
        ph = ','.join('?' * len(ids))
        cursor.execute(
            f"""SELECT t.name, t.color, COUNT(*) AS n FROM idea_tags it
                JOIN tags t ON t.id = it.tag_id
                WHERE it.idea_id IN ({ph}) GROUP BY t.id ORDER BY n DESC LIMIT 3""",
            ids,
        )
        top_tags = [{'name': r['name'], 'color': r['color'], 'count': r['n']} for r in cursor.fetchall()]
    conn.close()

    def summarize(rs):
        return {'ideas': len(rs), 'words': sum(_word_count(r['content']) for r in rs)}

    base = {
        'month': month,
        'available': available,
        'is_current': start <= today < end,
        'previous': summarize(prev_rows),
    }
    if not cur_rows:
        return jsonify({**base, 'empty': True}), 200

    per_day: dict[str, list[int]] = {}
    dow = [0] * 7
    parts = {'morning': 0, 'afternoon': 0, 'evening': 0, 'night': 0}
    texts = []
    for r in cur_rows:
        day = r['timestamp'][:10]
        w = _word_count(r['content'])
        cell = per_day.setdefault(day, [0, 0])
        cell[0] += 1
        cell[1] += w
        d = datetime.strptime(day, '%Y-%m-%d').date()
        dow[d.weekday()] += 1
        h = int(r['timestamp'][11:13] or 0)
        parts['morning' if 5 <= h < 12 else 'afternoon' if h < 17 and h >= 12
              else 'evening' if 17 <= h < 22 else 'night'] += 1
        if (r['content'] or '').strip():
            texts.append((r, w))

    busiest = max(per_day.items(), key=lambda kv: (kv[1][0], kv[1][1]))
    longest = max(texts, key=lambda t: t[1]) if texts else None

    def note(r, w=None):
        return {'id': r['id'], 'timestamp': r['timestamp'], 'snippet': _snippet(r['content']),
                'words': w if w is not None else _word_count(r['content'])}

    days_in_scope = ((min(today, end - timedelta(days=1)) if start <= today < end
                      else end - timedelta(days=1)) - start).days + 1
    return jsonify({
        **base,
        'empty': False,
        **summarize(cur_rows),
        'active_days': len(per_day),
        'days_in_month': days_in_scope,
        'longest_run': _longest_run(sorted(datetime.strptime(d, '%Y-%m-%d').date() for d in per_day)),
        'per_day': per_day,
        'busiest_day': {'date': busiest[0], 'ideas': busiest[1][0], 'words': busiest[1][1]},
        'top_weekday': max(range(7), key=lambda i: dow[i]),  # Monday = 0
        'time_of_day': max(parts.items(), key=lambda kv: kv[1])[0],
        'mood': mood,
        'top_tags': top_tags,
        'starred': sum(1 for r in cur_rows if r['starred']),
        'replies': sum(1 for r in cur_rows if r['parent_id']),
        'prompts_answered': sum(1 for r in cur_rows if r['prompt']),
        'longest_note': note(*longest) if longest else None,
        'first_note': note(texts[0][0]) if texts else None,
        'last_note': note(texts[-1][0]) if len(texts) > 1 else None,
    }), 200


# --- Time capsules -----------------------------------------------------------

CAPSULE_MAX_DAYS = 3660
NTFY_URL = os.environ.get('NTFY_URL', 'https://ntfy.sh').rstrip('/')
APP_URL = os.environ.get('APP_URL', 'https://ardi.tail351339.ts.net').rstrip('/')
_TOPIC_RE = re.compile(r'^[A-Za-z0-9_-]{8,64}$')


def _pretty_date(iso_day: str) -> str:
    d = datetime.strptime(iso_day[:10], '%Y-%m-%d')
    return f"{d.strftime('%b')} {d.day}, {d.year}"


def open_due_capsules(conn, user_id=None):
    """Turn every capsule whose day has come into an ordinary note.

    The note keeps the time it was written, and its prompt line says it was a
    capsule. BEGIN IMMEDIATE makes the check-and-insert atomic, so the cron
    notifier and a request opening the same capsule can't both insert it.
    Returns the number opened.
    """
    today = datetime.now(VANCOUVER_TZ).date().isoformat()
    cur = conn.cursor()
    q = 'SELECT * FROM capsules WHERE idea_id IS NULL AND unlock_on <= ?'
    args = [today]
    if user_id is not None:
        q += ' AND user_id = ?'
        args.append(user_id)
    if not cur.execute(q + ' LIMIT 1', args).fetchone():
        return 0  # the common case: no write lock taken
    cur.execute('BEGIN IMMEDIATE')
    rows = cur.execute(q, args).fetchall()
    for r in rows:
        label = f"Time capsule, sealed {_pretty_date(r['created_at'])}"
        prompt = f"{label} · {r['prompt']}"[:500] if r['prompt'] else label
        cur.execute(
            'INSERT INTO ideas (content, timestamp, user_id, prompt) VALUES (?, ?, ?, ?)',
            (r['content'], r['created_at'], r['user_id'], prompt),
        )
        cur.execute('UPDATE capsules SET idea_id = ? WHERE id = ?', (cur.lastrowid, r['id']))
    conn.commit()
    return len(rows)


def ntfy_send(topic: str, title: str, message: str, click: str | None = None, tags=None) -> bool:
    """Publish one notification. Never includes note text, only nudges."""
    body = {'topic': topic, 'title': title, 'message': message}
    if click:
        body['click'] = click
    if tags:
        body['tags'] = list(tags)
    req = urllib.request.Request(
        NTFY_URL, data=json.dumps(body).encode(), method='POST',
        headers={'Content-Type': 'application/json', 'User-Agent': 'ThinkTank/1.0'},
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return 200 <= resp.status < 300
    except Exception as e:  # network blips: the cron retries next run
        print(f"ntfy send failed: {e}", flush=True)
        return False


@app.route('/capsules', methods=['POST'])
def create_capsule():
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    data = request.get_json(silent=True) or {}
    content = data.get('content')
    if not isinstance(content, str) or not content.strip():
        return jsonify({'error': 'A capsule needs some writing.'}), 400
    if len(content) > 50000:
        return jsonify({'error': 'Too long.'}), 400
    today = datetime.now(VANCOUVER_TZ).date()
    try:
        unlock = datetime.strptime(str(data.get('unlock_on')), '%Y-%m-%d').date()
    except ValueError:
        return jsonify({'error': 'unlock_on must be YYYY-MM-DD'}), 400
    if unlock <= today or (unlock - today).days > CAPSULE_MAX_DAYS:
        return jsonify({'error': 'Pick a day between tomorrow and 10 years from now.'}), 400
    prompt = data.get('prompt')
    prompt = prompt.strip()[:400] if isinstance(prompt, str) and prompt.strip() else None
    now = datetime.now(VANCOUVER_TZ).strftime('%Y-%m-%d %H:%M:%S')
    conn = get_conn()
    cur = conn.cursor()
    cur.execute(
        'INSERT INTO capsules (user_id, content, prompt, created_at, unlock_on) VALUES (?, ?, ?, ?, ?)',
        (user_id, content, prompt, now, unlock.isoformat()),
    )
    cid = cur.lastrowid
    conn.commit()
    conn.close()
    return jsonify({'id': cid, 'unlock_on': unlock.isoformat(), 'created_at': now}), 201


@app.route('/capsules', methods=['GET'])
def list_capsules():
    """Sealed capsules (dates only, never their text) and opened-but-unread ones."""
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    conn = get_conn()
    open_due_capsules(conn, user_id)
    cur = conn.cursor()
    sealed = cur.execute(
        'SELECT id, created_at, unlock_on FROM capsules WHERE user_id = ? AND idea_id IS NULL ORDER BY unlock_on',
        (user_id,),
    ).fetchall()
    fresh = cur.execute(
        'SELECT id, idea_id, created_at, unlock_on FROM capsules '
        'WHERE user_id = ? AND idea_id IS NOT NULL AND seen = 0 ORDER BY unlock_on',
        (user_id,),
    ).fetchall()
    conn.close()
    return jsonify({
        'sealed': [dict(r) for r in sealed],
        'opened': [dict(r) for r in fresh],
    }), 200


@app.route('/capsules/<int:capsule_id>/seen', methods=['POST'])
def capsule_seen(capsule_id):
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    conn = get_conn()
    conn.execute('UPDATE capsules SET seen = 1 WHERE id = ? AND user_id = ? AND idea_id IS NOT NULL',
                 (capsule_id, user_id))
    conn.commit()
    conn.close()
    return jsonify({'ok': True}), 200


# --- Notifications (ntfy) ----------------------------------------------------

@app.route('/notify/settings', methods=['GET'])
def get_notify_settings():
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    conn = get_conn()
    r = conn.execute('SELECT topic, remind, remind_hour FROM notify_settings WHERE user_id = ?',
                     (user_id,)).fetchone()
    conn.close()
    return jsonify({
        'server': NTFY_URL,
        'topic': r['topic'] if r else None,
        'remind': bool(r['remind']) if r else True,
        'remind_hour': r['remind_hour'] if r else None,
    }), 200


@app.route('/notify/settings', methods=['POST'])
def save_notify_settings():
    """{generate: true} makes a fresh random topic; {topic: null} turns it off."""
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    data = request.get_json(silent=True) or {}
    conn = get_conn()
    r = conn.execute('SELECT topic, remind, remind_hour FROM notify_settings WHERE user_id = ?',
                     (user_id,)).fetchone()
    topic = r['topic'] if r else None
    remind = bool(r['remind']) if r else True
    remind_hour = r['remind_hour'] if r else None
    if data.get('generate'):
        topic = 'tt-' + secrets.token_urlsafe(18).replace('-', 'x').replace('_', 'y')
    elif 'topic' in data:
        t = data.get('topic')
        if t is None or t == '':
            topic = None
        elif isinstance(t, str) and _TOPIC_RE.match(t):
            topic = t
        else:
            conn.close()
            return jsonify({'error': 'Topic: 8–64 letters, numbers, - or _.'}), 400
    if 'remind' in data:
        remind = bool(data.get('remind'))
    if 'remind_hour' in data:
        h = data.get('remind_hour')
        if h is None:
            remind_hour = None  # back to "the hour you usually write"
        elif isinstance(h, int) and not isinstance(h, bool) and 0 <= h <= 23:
            remind_hour = h
        else:
            conn.close()
            return jsonify({'error': 'remind_hour: 0-23 or null.'}), 400
    conn.execute(
        'INSERT INTO notify_settings (user_id, topic, remind, remind_hour) VALUES (?, ?, ?, ?) '
        'ON CONFLICT(user_id) DO UPDATE SET topic = excluded.topic, remind = excluded.remind, '
        'remind_hour = excluded.remind_hour',
        (user_id, topic, int(remind), remind_hour),
    )
    conn.commit()
    conn.close()
    return jsonify({'server': NTFY_URL, 'topic': topic, 'remind': remind, 'remind_hour': remind_hour}), 200


@app.route('/notify/test', methods=['POST'])
def notify_test():
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    conn = get_conn()
    r = conn.execute('SELECT topic FROM notify_settings WHERE user_id = ?', (user_id,)).fetchone()
    conn.close()
    if not r or not r['topic']:
        return jsonify({'error': 'Turn notifications on first.'}), 400
    ok = ntfy_send(r['topic'], 'Think Tank', 'Notifications are working.', click=APP_URL)
    return (jsonify({'ok': True}), 200) if ok else (jsonify({'error': 'Could not reach ntfy.'}), 502)


CAPTURED_AT_MAX_AGE_DAYS = 30


def _capture_timestamp(captured_at) -> str:
    """When the thought was captured, as a Vancouver "YYYY-MM-DD HH:MM:SS".

    An idea written offline syncs later; its diary time should be when it was
    written, not when the phone got signal back. The client's claim is accepted
    only if it is well-formed, not in the future, and recent. Anything else
    falls back to now.
    """
    now = datetime.now(VANCOUVER_TZ).replace(tzinfo=None)
    if isinstance(captured_at, str):
        try:
            claimed = datetime.strptime(captured_at, "%Y-%m-%d %H:%M:%S")
            age = (now - claimed).total_seconds()
            if -300 <= age <= CAPTURED_AT_MAX_AGE_DAYS * 86400:
                return min(claimed, now).strftime("%Y-%m-%d %H:%M:%S")
        except ValueError:
            pass
    return now.strftime("%Y-%m-%d %H:%M:%S")


@app.route('/ideas', methods=['POST'])
def create_idea():
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    data = request.get_json()
    content = data.get('content', '')
    category_id = data.get('category_id')

    # Optional idempotency key, sent by the app's outbox. Callers that don't send
    # one (MCP gateway, scripts) behave exactly as before.
    client_id = data.get('client_id')
    if not isinstance(client_id, str) or not (8 <= len(client_id) <= 64):
        client_id = None

    # Optional location. Accept only well-formed floats in valid ranges so we
    # never persist garbage from a misbehaving client. If either axis is
    # missing or out-of-range we drop the location entirely — idea still saves.
    lat_in = data.get('latitude')
    lng_in = data.get('longitude')
    latitude: float | None = None
    longitude: float | None = None
    try:
        if lat_in is not None and lng_in is not None:
            latf = float(lat_in)
            lngf = float(lng_in)
            if -90.0 <= latf <= 90.0 and -180.0 <= lngf <= 180.0:
                latitude = latf
                longitude = lngf
    except (TypeError, ValueError):
        pass

    prompt = data.get('prompt')
    prompt = prompt.strip()[:500] if isinstance(prompt, str) and prompt.strip() else None
    parent_id = data.get('parent_id')
    if not isinstance(parent_id, int) or isinstance(parent_id, bool):
        parent_id = None

    try:
        conn = get_conn()
        cursor = conn.cursor()

        if parent_id is not None:
            cursor.execute('SELECT 1 FROM ideas WHERE id = ? AND user_id = ?', (parent_id, user_id))
            if cursor.fetchone() is None:
                parent_id = None  # never link to someone else's note; still save the reply

        # Validated before the insert so a bad tag id costs nothing — the idea
        # is never written, matching the "nothing partially applied" rule in
        # set_idea_tags.
        tag_ids = _validate_tag_ids(cursor, user_id, data.get('tag_ids'))
        if tag_ids is None:
            conn.close()
            return jsonify({'error': 'Unknown tag.'}), 400
        if not _category_belongs_to(cursor, user_id, category_id):
            conn.close()
            return jsonify({'error': 'Unknown category.'}), 400

        in_thread = 1 if parent_id is not None and data.get('thread') is True else 0

        def _already_saved():
            cursor.execute(
                'SELECT id, latitude, longitude, location_name FROM ideas '
                'WHERE user_id = ? AND client_id = ?', (user_id, client_id))
            row = cursor.fetchone()
            if row is None:
                return None
            return jsonify({
                'id': row[0], 'message': 'Idea saved.', 'duplicate': True,
                'latitude': row[1], 'longitude': row[2], 'location_name': row[3],
            }), 200

        if client_id is not None:
            saved = _already_saved()
            if saved:
                conn.close()
                return saved

        vancouver_time = _capture_timestamp(data.get('captured_at') if client_id else None)
        try:
            cursor.execute(
                'INSERT INTO ideas (content, timestamp, category_id, user_id, latitude, longitude, client_id, parent_id, prompt, in_thread) '
                'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                (content, vancouver_time, category_id, user_id, latitude, longitude, client_id, parent_id, prompt, in_thread)
            )
        except sqlite3.IntegrityError:
            # Two copies of the same capture raced; the unique index let one in.
            conn.rollback()
            saved = _already_saved()
            conn.close()
            if saved:
                return saved
            raise
        idea_id = cursor.lastrowid
        if tag_ids:
            cursor.executemany(
                'INSERT INTO idea_tags (idea_id, tag_id) VALUES (?, ?)',
                [(idea_id, t) for t in tag_ids]
            )
        conn.commit()
        conn.close()

        # Fire-and-forget reverse geocode. Never blocks the capture response.
        if latitude is not None and longitude is not None:
            threading.Thread(
                target=_enrich_location_async,
                args=(idea_id, latitude, longitude),
                daemon=True,
            ).start()

        return jsonify({
            'id': idea_id,
            'message': 'Idea saved.',
            'latitude': latitude,
            'longitude': longitude,
            'location_name': None,
        }), 201
    except Exception as e:
        return jsonify({'error': str(e)}), 500


# --- Reverse geocoding (Nominatim / OpenStreetMap) ---
# Auto-attach location design: POST /ideas stores lat/lng synchronously; a
# daemon thread enriches the row with a human place name out of band. The
# client refetches and sees the name fill in seconds later. Same pattern as
# the daily summary (fire-and-forget bg thread, no gunicorn timeout risk).

import urllib.request  # noqa: E402
import urllib.parse  # noqa: E402

NOMINATIM_URL = "https://nominatim.openstreetmap.org/reverse"
# Nominatim ToS requires a contact User-Agent. Set to this project's identifier.
NOMINATIM_UA = "ThinkTank/1.0 (self-hosted personal PWA)"
NOMINATIM_TIMEOUT = 5  # seconds


def _pick_place_name(address: dict, display_name: str) -> str:
    """Choose a short, editorial place name from a Nominatim address block.
    Prefer POI → neighbourhood → suburb → city, then append city where useful.
    Falls back to the first two comma-separated tokens of display_name."""
    if not address:
        if display_name:
            return ", ".join(display_name.split(", ")[:2])
        return ""

    city = (
        address.get("city")
        or address.get("town")
        or address.get("village")
        or address.get("hamlet")
        or address.get("municipality")
        or ""
    )
    poi = (
        address.get("amenity")
        or address.get("shop")
        or address.get("tourism")
        or address.get("leisure")
        or address.get("building")
        or address.get("office")
    )
    area = address.get("neighbourhood") or address.get("suburb") or address.get("quarter")

    if poi and city:
        return f"{poi}, {city}"
    if poi:
        return poi
    if area and city and area != city:
        return f"{area}, {city}"
    if area:
        return area
    if city:
        state = address.get("state") or address.get("region") or ""
        return f"{city}, {state}".rstrip(", ") if state else city
    if display_name:
        return ", ".join(display_name.split(", ")[:2])
    return ""


def reverse_geocode(lat: float, lng: float) -> str | None:
    """Return a short place name, or None if the lookup fails."""
    try:
        params = urllib.parse.urlencode({
            "format": "jsonv2",
            "lat": f"{lat:.6f}",
            "lon": f"{lng:.6f}",
            # zoom=18 asks Nominatim for building-level detail so POI fields
            # (amenity, shop, leisure, building) come back populated. _pick_place_name
            # falls through to neighbourhood/city if no POI matches the coords.
            "zoom": "18",
            "addressdetails": "1",
        })
        req = urllib.request.Request(
            f"{NOMINATIM_URL}?{params}",
            headers={"User-Agent": NOMINATIM_UA, "Accept": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=NOMINATIM_TIMEOUT) as resp:
            body = resp.read()
        data = json.loads(body.decode("utf-8"))
        name = _pick_place_name(data.get("address") or {}, data.get("display_name") or "")
        return name or None
    except Exception:
        return None


def _enrich_location_async(idea_id: int, lat: float, lng: float) -> None:
    """Background worker: fetch a place name and UPDATE the idea row."""
    name = reverse_geocode(lat, lng)
    if not name:
        return
    try:
        conn = get_conn()
        conn.execute(
            'UPDATE ideas SET location_name = ? WHERE id = ? AND location_name IS NULL',
            (name, idea_id),
        )
        conn.commit()
        conn.close()
    except Exception:
        pass


# Mood value → label mapping. Keep in sync with frontend/lib/mood.ts MOOD_LABELS.
MOOD_LABELS = {
    1: "Very Unpleasant",
    2: "Unpleasant",
    3: "Slightly Unpleasant",
    4: "Neutral",
    5: "Slightly Pleasant",
    6: "Pleasant",
    7: "Very Pleasant",
}


@app.route('/moods', methods=['POST'])
def create_mood():
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401

    data = request.get_json() or {}
    mood_value = data.get('mood_value')
    if not isinstance(mood_value, int) or mood_value < 1 or mood_value > 7:
        return jsonify({'error': 'mood_value must be an integer 1-7'}), 400

    label = data.get('label') or None
    if label is not None and not isinstance(label, str):
        return jsonify({'error': 'label must be a string'}), 400

    try:
        conn = get_conn()
        cursor = conn.cursor()
        vancouver_time = datetime.now(VANCOUVER_TZ).strftime("%Y-%m-%d %H:%M:%S")
        cursor.execute(
            'INSERT INTO moods (mood_value, timestamp, user_id, label) VALUES (?, ?, ?, ?)',
            (mood_value, vancouver_time, user_id, label)
        )
        mood_id = cursor.lastrowid
        conn.commit()
        conn.close()
        return jsonify({
            'id': mood_id,
            'mood_value': mood_value,
            'timestamp': vancouver_time,
            'label': label,
            'cause': None,
            'idea_id': None,
        }), 201
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/moods', methods=['GET'])
def list_moods():
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401

    try:
        days = int(request.args.get('days', 30))
    except (TypeError, ValueError):
        days = 30
    if days < 1:
        days = 1
    if days > 3650:
        days = 3650

    try:
        conn = get_conn()
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()

        cursor.execute(
            '''SELECT id, mood_value, timestamp, label, cause, idea_id
               FROM moods
               WHERE user_id = ?
                 AND timestamp >= datetime('now', 'localtime', ?)
               ORDER BY timestamp ASC''',
            (user_id, f'-{days} days')
        )
        rows = cursor.fetchall()
        conn.close()

        moods = [
            {
                'id': r['id'],
                'mood_value': r['mood_value'],
                'timestamp': r['timestamp'],
                'label': r['label'],
                'cause': r['cause'],
                'idea_id': r['idea_id'],
            }
            for r in rows
        ]

        if moods:
            avg = sum(m['mood_value'] for m in moods) / len(moods)
            rounded = max(1, min(7, round(avg)))
            average = round(avg, 2)
            average_label = MOOD_LABELS[rounded]
        else:
            average = None
            average_label = None

        return jsonify({
            'moods': moods,
            'average': average,
            'average_label': average_label,
        }), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/moods/<int:mood_id>', methods=['DELETE'])
def delete_mood(mood_id):
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401

    try:
        conn = get_conn()
        cursor = conn.cursor()
        cursor.execute(
            'DELETE FROM moods WHERE id = ? AND user_id = ?',
            (mood_id, user_id)
        )
        deleted = cursor.rowcount
        conn.commit()
        conn.close()
        if deleted == 0:
            return jsonify({'error': 'Mood not found'}), 404
        return jsonify({'ok': True}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/ideas/<int:idea_id>/location', methods=['PUT'])
def fill_idea_location(idea_id):
    """Location for a note that was saved before the phone had a GPS fix. Only
    ever fills a blank: where something was written is never overwritten."""
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    data = request.get_json(silent=True) or {}
    try:
        lat, lng = float(data['latitude']), float(data['longitude'])
    except (KeyError, TypeError, ValueError):
        return jsonify({'error': 'Invalid location.'}), 400
    if not (-90.0 <= lat <= 90.0 and -180.0 <= lng <= 180.0):
        return jsonify({'error': 'Invalid location.'}), 400
    conn = get_conn()
    cursor = conn.cursor()
    cursor.execute('SELECT 1 FROM ideas WHERE id = ? AND user_id = ?', (idea_id, user_id))
    if cursor.fetchone() is None:
        conn.close()
        return jsonify({'error': 'Idea not found.'}), 404
    cursor.execute(
        'UPDATE ideas SET latitude = ?, longitude = ? WHERE id = ? AND latitude IS NULL',
        (lat, lng, idea_id),
    )
    filled = cursor.rowcount == 1
    conn.commit()
    conn.close()
    if filled:
        threading.Thread(target=_enrich_location_async, args=(idea_id, lat, lng), daemon=True).start()
    return jsonify({'filled': filled}), 200


@app.route('/ideas/<int:idea_id>', methods=['GET'])
def get_idea(idea_id):
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    try:
        conn = get_conn()
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()

        cursor.execute('''
            SELECT i.id, i.content, i.timestamp, i.media_type, i.has_media, i.starred, i.category_id,
                   i.latitude, i.longitude, i.location_name, i.parent_id, i.prompt,
                   c.name as category_name, c.color as category_color,
                   u.username as owner_username,
                   CASE WHEN sf.id IS NOT NULL THEN 1 ELSE 0 END as is_shared
            FROM ideas i
            LEFT JOIN categories c ON i.category_id = c.id
            LEFT JOIN users u ON i.user_id = u.id
            LEFT JOIN shared_feed sf ON sf.idea_id = i.id
            WHERE i.id = ? AND i.user_id = ?
        ''', (idea_id, user_id))
        row = cursor.fetchone()

        if not row:
            conn.close()
            return jsonify({'error': 'Idea not found.'}), 404

        cursor.execute(
            'SELECT id, filename, original_name, media_type, file_size FROM idea_media WHERE idea_id = ?',
            (idea_id,)
        )
        media = [{
            'id': m['id'],
            'filename': m['filename'],
            **_covers.fields(m['filename'], m['media_type']),
            'media_type': m['media_type'],
            'file_size': m['file_size'],
            'url': f"/api/flask/uploads/{m['filename']}"
        } for m in cursor.fetchall()]

        tags = _tags_for_ideas(cursor, [idea_id]).get(idea_id, [])
        conn.close()
        return jsonify(_serialize_idea(row, media, tags)), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/ideas/<int:idea_id>', methods=['PATCH'])
def update_idea(idea_id):
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    data = request.get_json()
    try:
        conn = get_conn()
        cursor = conn.cursor()

        updates = []
        values = []
        if 'content' in data:
            updates.append('content = ?')
            values.append(data['content'])
        if 'category_id' in data:
            if not _category_belongs_to(cursor, user_id, data['category_id']):
                conn.close()
                return jsonify({'error': 'Unknown category.'}), 400
            updates.append('category_id = ?')
            values.append(data['category_id'])

        if not updates:
            conn.close()
            return jsonify({'error': 'No fields to update.'}), 400

        values.extend([idea_id, user_id])
        cursor.execute(f"UPDATE ideas SET {', '.join(updates)} WHERE id = ? AND user_id = ?", values)

        if cursor.rowcount == 0:
            conn.close()
            return jsonify({'error': 'Idea not found.'}), 404

        conn.commit()
        conn.close()

        return jsonify({'message': 'Idea updated.'}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/ideas/<int:idea_id>', methods=['DELETE'])
def delete_idea(idea_id):
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    try:
        conn = get_conn()
        cursor = conn.cursor()

        cursor.execute('SELECT parent_id FROM ideas WHERE id = ? AND user_id = ?', (idea_id, user_id))
        doomed = cursor.fetchone()
        if not doomed:
            conn.close()
            return jsonify({'error': 'Idea not found.'}), 404

        # Replies are never lost with it: they move up to its parent, or become
        # ordinary ideas in the feed if it had none.
        grandparent = doomed[0]
        cursor.execute(
            'UPDATE ideas SET parent_id = ?, in_thread = CASE WHEN ? IS NULL THEN 0 ELSE in_thread END '
            'WHERE parent_id = ? AND user_id = ?',
            (grandparent, grandparent, idea_id, user_id),
        )

        cursor.execute('SELECT filename FROM idea_media WHERE idea_id = ?', (idea_id,))
        media_files = [row[0] for row in cursor.fetchall()]

        cursor.execute('DELETE FROM idea_media WHERE idea_id = ?', (idea_id,))
        cursor.execute('DELETE FROM ideas WHERE id = ? AND user_id = ?', (idea_id, user_id))
        conn.commit()
        conn.close()

        for filename in media_files:
            filepath = os.path.join('uploads', filename)
            if os.path.exists(filepath):
                os.remove(filepath)
            _covers.remove_all(filename)  # a song's or a picked cover, with its extras

        return jsonify({'message': 'Idea deleted.'}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/ideas/<int:idea_id>/star', methods=['PATCH'])
def star_idea(idea_id):
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    data = request.get_json()
    starred = bool(data.get('starred', False))
    try:
        conn = get_conn()
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()
        # Starring an already-starred note keeps its original star time.
        now = datetime.now(VANCOUVER_TZ).strftime("%Y-%m-%d %H:%M:%S")
        cursor.execute(
            '''UPDATE ideas SET starred = ?,
                   starred_at = CASE WHEN ? = 0 THEN NULL
                                     WHEN starred = 1 AND starred_at IS NOT NULL THEN starred_at
                                     ELSE ? END
               WHERE id = ? AND user_id = ?''',
            (int(starred), int(starred), now, idea_id, user_id),
        )
        if cursor.rowcount == 0:
            conn.close()
            return jsonify({'error': 'Idea not found.'}), 404
        conn.commit()

        cursor.execute('''
            SELECT i.id, i.content, i.timestamp, i.media_type, i.has_media, i.starred, i.starred_at,
                   i.category_id, c.name as category_name, c.color as category_color
            FROM ideas i
            LEFT JOIN categories c ON i.category_id = c.id
            WHERE i.id = ?
        ''', (idea_id,))
        row = cursor.fetchone()
        cursor.execute(
            'SELECT id, filename, media_type, file_size FROM idea_media WHERE idea_id = ?',
            (idea_id,)
        )
        media = [{
            'id': m['id'],
            'filename': m['filename'],
            **_covers.fields(m['filename'], m['media_type']),
            'media_type': m['media_type'],
            'file_size': m['file_size'],
            'url': f"/api/flask/uploads/{m['filename']}"
        } for m in cursor.fetchall()]
        conn.close()

        return jsonify({
            'id': row['id'],
            'content': row['content'],
            'timestamp': row['timestamp'],
            'media_type': row['media_type'] or 'text',
            'has_media': bool(row['has_media']),
            'starred': bool(row['starred']),
            'starred_at': row['starred_at'],
            'category': {'id': row['category_id'], 'name': row['category_name'], 'color': row['category_color']} if row['category_id'] else None,
            'media': media,
        }), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/upload', methods=['POST'])
def upload_file():
    if 'file' not in request.files:
        return jsonify({'error': 'No file provided.'}), 400

    file = request.files['file']
    idea_id = request.form.get('idea_id')

    if not idea_id:
        return jsonify({'error': 'idea_id is required.'}), 400
    try:
        idea_id = int(idea_id)
    except (TypeError, ValueError):
        return jsonify({'error': 'idea_id must be an integer.'}), 400

    if not file.filename:
        return jsonify({'error': 'Empty filename.'}), 400

    content_type = file.content_type or ''
    if not content_type or content_type == 'application/octet-stream':
        guessed, _ = _mimetypes.guess_type(file.filename)
        content_type = guessed or ''
    if is_heic(file.filename, content_type):
        content_type = 'image/heic'  # mimetypes doesn't know .heic on every Python
    is_document = _extension(file.filename) in DOCUMENT_EXTS

    if not is_document and not any(content_type.startswith(p) for p in ALLOWED_MIME_PREFIXES):
        return jsonify({'error': f'File type not allowed: {content_type or "unknown"}'}), 400
    if not is_document:
        kind = content_type.split('/', 1)[0]
        if _extension(file.filename) not in MEDIA_TYPES.get(kind, {}):
            ext = _extension(file.filename)
            return jsonify({'error': f'File type not allowed: {"." + ext if ext else "no extension"}'}), 400

    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    # Both the username and idea_id end up in a filesystem path, so take the username
    # from the DB row (never the raw header) and require the idea to belong to this user.
    conn = get_conn()
    row = conn.execute(
        'SELECT u.username, i.user_id FROM users u LEFT JOIN ideas i ON i.id = ? WHERE u.id = ?',
        (idea_id, user_id),
    ).fetchone()
    conn.close()
    if not row or row[1] != user_id:
        return jsonify({'error': 'Idea not found.'}), 404
    username = row[0]

    try:
        sanitized = sanitize_filename(file.filename)
        stored_filename = f"{username}/{idea_id}_{sanitized}"
        filepath = os.path.join('uploads', stored_filename)
        uploads_root = os.path.realpath('uploads')
        if not os.path.realpath(filepath).startswith(uploads_root + os.sep):
            return jsonify({'error': 'Invalid upload path.'}), 400

        os.makedirs(os.path.dirname(filepath), exist_ok=True)
        file.save(filepath)
        uploaded_bytes = os.path.getsize(filepath)

        if content_type == 'image/heic' and HEIC_SUPPORTED:
            jpeg_filename = os.path.splitext(stored_filename)[0] + '.jpg'
            jpeg_path = os.path.join('uploads', jpeg_filename)
            try:
                convert_heic_to_jpeg(filepath, jpeg_path)
                stored_filename, filepath, content_type = jpeg_filename, jpeg_path, 'image/jpeg'
            except Exception:
                # Keep the HEIC as-is rather than lose the photo; Safari can still show it.
                app.logger.exception('HEIC conversion failed for %s', stored_filename)

        if content_type.startswith('audio/') and _extension(stored_filename) == 'wav':
            float_fmt = _wav_fix.float_wav_format(filepath)
            if float_fmt:
                # Safari can't play float WAVs: serve a 16-bit copy under the same
                # name and keep the original beside it (never served).
                original = os.path.splitext(filepath)[0] + '.float.wav'
                try:
                    os.replace(filepath, original)
                    _wav_fix.convert_float_wav(original, filepath, float_fmt)
                except Exception:
                    app.logger.exception('WAV conversion failed for %s', stored_filename)
                    if not os.path.exists(filepath) and os.path.exists(original):
                        os.replace(original, filepath)

        file_size = os.path.getsize(filepath)

        if is_document:
            media_type = 'file'
        elif file.filename == 'sketch.png':
            media_type = 'sketch'
        elif content_type.startswith('image/'):
            media_type = 'image'
        elif content_type.startswith('audio/'):
            media_type = 'audio'
        else:
            media_type = 'video'

        conn = get_conn()
        cursor = conn.cursor()
        vancouver_time = datetime.now(VANCOUVER_TZ).strftime("%Y-%m-%d %H:%M:%S")

        cursor.execute(
            'INSERT INTO idea_media (idea_id, filename, original_name, media_type, file_size, created_at) VALUES (?, ?, ?, ?, ?, ?)',
            (idea_id, stored_filename, file.filename, media_type, file_size, vancouver_time)
        )
        media_id = cursor.lastrowid

        cursor.execute('SELECT media_type FROM ideas WHERE id = ?', (idea_id,))
        row = cursor.fetchone()
        if row:
            current_type = row[0] or 'text'
            if current_type == 'text':
                new_type = media_type
            elif current_type != media_type:
                new_type = 'mixed'
            else:
                new_type = current_type
            cursor.execute(
                'UPDATE ideas SET media_type = ?, has_media = 1 WHERE id = ?',
                (new_type, idea_id)
            )

        conn.commit()
        conn.close()

        if media_type in ('image', 'sketch'):
            warm_thumbs(stored_filename)

        g.uploaded_file_bytes = uploaded_bytes
        return jsonify({
            'id': media_id,
            'filename': stored_filename,
            'url': f'/api/flask/uploads/{stored_filename}'
        }), 201
    except Exception:
        app.logger.exception('upload failed')
        return jsonify({'error': 'Upload failed.'}), 500


def _can_view_upload(filename: str) -> bool:
    """Avatars are visible within the caller's circle (members or guests). Any
    other file must be on an idea the caller owns, or one shared in that circle."""
    user_id = get_user_id()
    if user_id is None:
        return False
    guest = _is_guest(user_id)
    conn = get_conn()
    if filename.startswith('avatars/'):
        row = conn.execute('SELECT id FROM users WHERE avatar_filename = ?', (filename[len('avatars/'):],)).fetchone()
        conn.close()
        return bool(row) and (row[0] == user_id or _is_guest(row[0]) == guest)
    row = conn.execute(
        f'''SELECT 1 FROM idea_media m
           JOIN ideas i ON i.id = m.idea_id
           LEFT JOIN shared_feed sf ON sf.idea_id = i.id
           WHERE m.filename = ? AND (i.user_id = ? OR (sf.id IS NOT NULL AND {_guest_sql('i.user_id')} = ?))
           LIMIT 1''',
        (filename, user_id, guest),
    ).fetchone()
    conn.close()
    return row is not None


@app.after_request
def _harden_upload_responses(response):
    # Uploaded files keep the name the client gave them, so one could be HTML or
    # SVG. nosniff + a sandbox CSP stop it running script on the app's origin if
    # opened directly; images/video/audio embedded in pages are unaffected.
    if request.path.startswith('/uploads/'):
        response.headers['Cache-Control'] = 'private, no-store'
        response.headers['X-Content-Type-Options'] = 'nosniff'
        response.headers['Content-Security-Policy'] = "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'"
    return response


def _send_upload(filename):
    """Serve an upload. Documents always download (octet-stream, attachment,
    original name); media is served as itself, with Range support for seeking."""
    conn = get_conn()
    row = conn.execute(
        'SELECT media_type, original_name FROM idea_media WHERE filename = ? LIMIT 1', (filename,)
    ).fetchone()
    conn.close()
    if row and row[0] == 'file':
        return send_from_directory(
            'uploads', filename, as_attachment=True, mimetype='application/octet-stream',
            download_name=row[1] or os.path.basename(filename),
        )
    # Avatars have no idea_media row and are images; sketches are PNGs.
    kind = {'sketch': 'image', None: 'image'}.get(row[0] if row else None, row[0] if row else 'image')
    mimetype = MEDIA_TYPES.get(kind, {}).get(_extension(filename))
    if mimetype is None:
        # Not a known media file (say, one stored before extensions were
        # checked): a download, never rendered.
        return send_from_directory('uploads', filename, as_attachment=True,
                                   mimetype='application/octet-stream')
    return send_from_directory('uploads', filename, mimetype=mimetype)


@app.route('/uploads/<path:filename>')
def serve_upload(filename):
    if not _can_view_upload(filename):
        return jsonify({'error': 'Not found'}), 404
    return _send_upload(filename)


# --- Thumbnails ---
# Cards show images at 80px and the detail page at phone width, but uploads are
# full-resolution phone photos (~650 KB avg). Serve resized WebP copies instead,
# generated once and cached on disk next to the originals.
THUMB_WIDTHS = (240, 1080)
# Avatars show at 30-40px. Store them at most this big on the long side, so a
# phone never decodes a full-size photo for every post on the Feed.
AVATAR_MAX_PX = 384


def _shrink_avatar(path):
    """Resize an avatar in place if it is larger than AVATAR_MAX_PX, keeping its
    format (the stored name, user.ext, depends on it)."""
    from PIL import Image, ImageOps
    with Image.open(path) as im:
        if max(im.size) <= AVATAR_MAX_PX:
            return
        fmt = im.format or 'JPEG'
        im = ImageOps.exif_transpose(im)
        im.thumbnail((AVATAR_MAX_PX, AVATAR_MAX_PX), Image.LANCZOS)
        if fmt == 'JPEG' and im.mode not in ('RGB', 'L'):
            im = im.convert('RGB')
        im.save(path, fmt, **({'quality': 85} if fmt in ('JPEG', 'WEBP') else {'optimize': True}))


def _avatar_url(filename):
    """Avatar link with a version, so a changed or shrunk avatar is fetched again
    instead of a phone keeping its cached copy."""
    if not filename:
        return None
    try:
        v = int(os.path.getmtime(os.path.join('uploads', 'avatars', filename)))
    except OSError:
        v = 0
    return f"/api/flask/uploads/avatars/{filename}?v={v}"
THUMB_DIR = os.path.join('uploads', '.thumbs')
_THUMB_EXTS = ('.jpg', '.jpeg', '.png', '.webp', '.gif')
_thumb_lock = threading.Lock()


def _thumb_path(filename, width):
    return os.path.join(THUMB_DIR, str(width), filename + '.webp')


def _make_thumb(filename, width):
    """Create the thumbnail if missing. Returns its path, or None if the source
    can't be thumbnailed (unknown format, missing file) — callers fall back to
    the original."""
    from PIL import Image, ImageOps
    from werkzeug.utils import safe_join

    if width not in THUMB_WIDTHS or not filename.lower().endswith(_THUMB_EXTS):
        return None
    src = safe_join('uploads', filename)
    if not src or not os.path.isfile(src):
        return None
    dest = _thumb_path(filename, width)
    if os.path.isfile(dest):
        return dest
    with _thumb_lock:  # one conversion at a time keeps the 4 gunicorn threads responsive
        if os.path.isfile(dest):
            return dest
        try:
            with Image.open(src) as im:
                im = ImageOps.exif_transpose(im)  # phone photos store rotation in EXIF
                if im.mode not in ('RGB', 'RGBA'):
                    im = im.convert('RGBA' if 'A' in im.getbands() else 'RGB')
                if im.width > width:
                    im.thumbnail((width, width * 4), Image.LANCZOS)
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                # A name of its own: other workers may be making the same thumbnail.
                handle, tmp = tempfile.mkstemp(suffix='.tmp', dir=os.path.dirname(dest))
                os.close(handle)
                try:
                    im.save(tmp, 'WEBP', quality=78, method=4)
                    os.chmod(tmp, 0o644)
                    os.replace(tmp, dest)  # atomic: readers never see a half-written file
                finally:
                    if os.path.exists(tmp):
                        os.remove(tmp)
            return dest
        except Exception:
            return None


def warm_thumbs(filename):
    """Pre-generate every size in the background right after an upload, so the
    first view never waits on a resize."""
    def run():
        for w in THUMB_WIDTHS:
            _make_thumb(filename, w)
    threading.Thread(target=run, daemon=True).start()


@app.route('/uploads/thumb/<int:width>/<path:filename>')
def serve_thumb(width, filename):
    if not _can_view_upload(filename):
        return jsonify({'error': 'Not found'}), 404
    path = _make_thumb(filename, width)
    if not path:
        return _send_upload(filename)
    return send_from_directory(
        os.path.dirname(path), os.path.basename(path), mimetype='image/webp', max_age=31536000,
    )


# --- Feed API ---

@app.route('/leaderboard', methods=['GET'])
def get_leaderboard():
    """Words written this week (Monday to Sunday, Vancouver) per person in the
    caller's circle. Counts only, never note text. Members all appear. Guests are
    strangers to each other, so one is listed only after sharing to the feed."""
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    guest = _is_guest(user_id)
    today = datetime.now(VANCOUVER_TZ).date()
    start = today - timedelta(days=today.weekday())
    visible = 'AND (u.id = ? OR u.id IN (SELECT user_id FROM shared_feed))' if guest else ''
    conn = get_conn()
    try:
        people = {
            row[0]: {'username': row[1], 'display_name': row[3] or row[1], 'avatar_url': _avatar_url(row[2]),
                     'words': 0, 'notes': 0, 'is_me': row[0] == user_id}
            for row in conn.execute(
                f'''SELECT u.id, u.username, u.avatar_filename, u.display_name FROM users u
                    WHERE {_guest_sql('u.id')} = ?
                      AND COALESCE((SELECT blocked FROM google_accounts WHERE user_id = u.id), 0) = 0
                      {visible}''',
                (guest, user_id) if guest else (guest,))
        }
        for author, content in conn.execute(
                'SELECT user_id, content FROM ideas WHERE timestamp >= ? AND timestamp < ?',
                (start.isoformat(), (start + timedelta(days=7)).isoformat())):
            if author in people:
                people[author]['words'] += _word_count(content)
                people[author]['notes'] += 1
    finally:
        conn.close()
    entries = sorted(people.values(), key=lambda p: (-p['words'], p['username']))
    for i, p in enumerate(entries):
        tied = i and p['words'] == entries[i - 1]['words']
        p['rank'] = entries[i - 1]['rank'] if tied else i + 1
    return jsonify({'week_start': start.isoformat(), 'entries': entries}), 200


@app.route('/feed', methods=['GET'])
def get_feed():
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    try:
        conn = get_conn()
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()

        cursor.execute('''
            SELECT sf.id, sf.idea_id, sf.user_id, sf.shared_at,
                   i.content,
                   u.username as author_username,
                   u.display_name as author_display_name,
                   u.avatar_filename,
                   CASE WHEN fs.id IS NOT NULL THEN 1 ELSE 0 END as viewer_starred
            FROM shared_feed sf
            JOIN ideas i ON i.id = sf.idea_id
            JOIN users u ON u.id = sf.user_id
            LEFT JOIN feed_stars fs ON fs.idea_id = sf.idea_id AND fs.user_id = ?
            WHERE ''' + _guest_sql('sf.user_id') + ''' = ?
            ORDER BY sf.shared_at DESC
        ''', (user_id, _is_guest(user_id)))
        rows = cursor.fetchall()

        idea_ids = [r['idea_id'] for r in rows]
        media_by_idea = {}
        if idea_ids:
            placeholders = ','.join('?' * len(idea_ids))
            cursor.execute(
                f'SELECT id, idea_id, filename, media_type, file_size FROM idea_media WHERE idea_id IN ({placeholders})',
                idea_ids
            )
            for m in cursor.fetchall():
                media_by_idea.setdefault(m['idea_id'], []).append({
                    'id': m['id'],
                    'filename': m['filename'],
                    **_covers.fields(m['filename'], m['media_type']),
                    'media_type': m['media_type'],
                    'file_size': m['file_size'],
                    'url': f"/api/flask/uploads/{m['filename']}"
                })

        posts = []
        for row in rows:
            avatar_url = _avatar_url(row['avatar_filename'])
            posts.append({
                'id': row['id'],
                'idea_id': row['idea_id'],
                'shared_at': row['shared_at'],
                'author': {
                    'username': row['author_username'],
                    'display_name': row['author_display_name'] or row['author_username'],
                    'avatar_url': avatar_url,
                },
                'content': row['content'],
                'media': media_by_idea.get(row['idea_id'], []),
                'is_mine': row['user_id'] == user_id,
                'viewer_starred': bool(row['viewer_starred']),
            })

        conn.close()
        return jsonify({'posts': posts}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/feed/share/<int:idea_id>', methods=['POST'])
def share_idea(idea_id):
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    try:
        conn = get_conn()
        cursor = conn.cursor()

        cursor.execute('SELECT id FROM ideas WHERE id = ? AND user_id = ?', (idea_id, user_id))
        if not cursor.fetchone():
            conn.close()
            return jsonify({'error': 'Idea not found or not yours'}), 403

        vancouver_time = datetime.now(VANCOUVER_TZ).strftime("%Y-%m-%d %H:%M:%S")
        try:
            cursor.execute(
                'INSERT INTO shared_feed (idea_id, user_id, shared_at) VALUES (?, ?, ?)',
                (idea_id, user_id, vancouver_time)
            )
            shared_id = cursor.lastrowid
        except sqlite3.IntegrityError:
            conn.close()
            return jsonify({'error': 'Already shared'}), 409

        conn.commit()
        conn.close()
        return jsonify({'id': shared_id}), 201
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/feed/share/<int:idea_id>', methods=['DELETE'])
def unshare_idea(idea_id):
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    try:
        conn = get_conn()
        cursor = conn.cursor()

        cursor.execute(
            'DELETE FROM shared_feed WHERE idea_id = ? AND user_id = ?',
            (idea_id, user_id)
        )
        conn.commit()
        conn.close()
        return jsonify({'message': 'Unshared'}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/feed/ideas/<int:idea_id>', methods=['GET'])
def get_feed_idea(idea_id):
    """Return any shared idea — accessible to all logged-in users, not just the owner."""
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    try:
        conn = get_conn()
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()

        cursor.execute('''
            SELECT sf.shared_at, sf.user_id as author_id,
                   i.id, i.content, i.timestamp, i.media_type, i.has_media, i.starred, i.category_id,
                   c.name as category_name, c.color as category_color,
                   u.username as author_username,
                   u.display_name as author_display_name,
                   u.avatar_filename,
                   CASE WHEN fs.id IS NOT NULL THEN 1 ELSE 0 END as viewer_starred
            FROM shared_feed sf
            JOIN ideas i ON i.id = sf.idea_id
            JOIN users u ON u.id = sf.user_id
            LEFT JOIN categories c ON i.category_id = c.id
            LEFT JOIN feed_stars fs ON fs.idea_id = sf.idea_id AND fs.user_id = ?
            WHERE sf.idea_id = ? AND ''' + _guest_sql('sf.user_id') + ''' = ?
        ''', (user_id, idea_id, _is_guest(user_id)))
        row = cursor.fetchone()

        if not row:
            conn.close()
            return jsonify({'error': 'Not found or not shared'}), 404

        cursor.execute(
            'SELECT id, filename, media_type, file_size FROM idea_media WHERE idea_id = ?',
            (idea_id,)
        )
        media = [{
            'id': m['id'],
            'filename': m['filename'],
            **_covers.fields(m['filename'], m['media_type']),
            'media_type': m['media_type'],
            'file_size': m['file_size'],
            'url': f"/api/flask/uploads/{m['filename']}"
        } for m in cursor.fetchall()]

        avatar_url = _avatar_url(row['avatar_filename'])

        conn.close()
        return jsonify({
            'id': row['id'],
            'content': row['content'],
            'timestamp': row['timestamp'],
            'media_type': row['media_type'] or 'text',
            'has_media': bool(row['has_media']),
            'shared_at': row['shared_at'],
            'author': {'username': row['author_username'], 'avatar_url': avatar_url,
                       'display_name': row['author_display_name'] or row['author_username']},
            'is_mine': row['author_id'] == user_id,
            'viewer_starred': bool(row['viewer_starred']),
            'category': {'id': row['category_id'], 'name': row['category_name'], 'color': row['category_color']} if row['category_id'] else None,
            'media': media,
        }), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/feed/star/<int:idea_id>', methods=['POST'])
def star_feed_post(idea_id):
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    try:
        conn = get_conn()
        cursor = conn.cursor()
        # Must be a shared idea
        cursor.execute('SELECT id FROM shared_feed WHERE idea_id = ? AND ' + _guest_sql('shared_feed.user_id') + ' = ?',
                       (idea_id, _is_guest(user_id)))
        if not cursor.fetchone():
            conn.close()
            return jsonify({'error': 'Post not found in feed'}), 404
        vancouver_time = datetime.now(VANCOUVER_TZ).strftime("%Y-%m-%d %H:%M:%S")
        try:
            cursor.execute(
                'INSERT INTO feed_stars (user_id, idea_id, starred_at) VALUES (?, ?, ?)',
                (user_id, idea_id, vancouver_time)
            )
        except sqlite3.IntegrityError:
            pass  # Already starred — idempotent
        conn.commit()
        conn.close()
        return jsonify({'message': 'Starred'}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/feed/star/<int:idea_id>', methods=['DELETE'])
def unstar_feed_post(idea_id):
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    try:
        conn = get_conn()
        cursor = conn.cursor()
        cursor.execute(
            'DELETE FROM feed_stars WHERE user_id = ? AND idea_id = ?',
            (user_id, idea_id)
        )
        conn.commit()
        conn.close()
        return jsonify({'message': 'Unstarred'}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/feed/starred', methods=['GET'])
def get_starred_feed_posts():
    """Returns feed posts starred by the current viewer."""
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    try:
        conn = get_conn()
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()

        cursor.execute('''
            SELECT sf.id, sf.idea_id, sf.user_id, sf.shared_at, fs.starred_at,
                   i.content,
                   u.username as author_username,
                   u.display_name as author_display_name,
                   u.avatar_filename
            FROM feed_stars fs
            JOIN shared_feed sf ON sf.idea_id = fs.idea_id
            JOIN ideas i ON i.id = sf.idea_id
            JOIN users u ON u.id = sf.user_id
            WHERE fs.user_id = ? AND ''' + _guest_sql('sf.user_id') + ''' = ?
            ORDER BY fs.starred_at DESC
        ''', (user_id, _is_guest(user_id)))
        rows = cursor.fetchall()

        idea_ids = [r['idea_id'] for r in rows]
        media_by_idea = {}
        if idea_ids:
            placeholders = ','.join('?' * len(idea_ids))
            cursor.execute(
                f'SELECT id, idea_id, filename, media_type, file_size FROM idea_media WHERE idea_id IN ({placeholders})',
                idea_ids
            )
            for m in cursor.fetchall():
                media_by_idea.setdefault(m['idea_id'], []).append({
                    'id': m['id'],
                    'filename': m['filename'],
                    **_covers.fields(m['filename'], m['media_type']),
                    'media_type': m['media_type'],
                    'file_size': m['file_size'],
                    'url': f"/api/flask/uploads/{m['filename']}"
                })

        posts = []
        for row in rows:
            avatar_url = _avatar_url(row['avatar_filename'])
            posts.append({
                'id': row['id'],
                'idea_id': row['idea_id'],
                'shared_at': row['shared_at'],
                'author': {'username': row['author_username'], 'avatar_url': avatar_url,
                       'display_name': row['author_display_name'] or row['author_username']},
                'content': row['content'],
                'media': media_by_idea.get(row['idea_id'], []),
                'is_mine': row['user_id'] == user_id,
                'viewer_starred': True,
                'starred_at': row['starred_at'],
            })

        conn.close()
        return jsonify({'posts': posts}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


# --- Profile API ---

@app.route('/profile', methods=['GET'])
def get_profile():
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    try:
        conn = get_conn()
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()
        cursor.execute('SELECT username, avatar_filename, display_name, display_name_changed_at '
                       'FROM users WHERE id = ?', (user_id,))
        row = cursor.fetchone()
        conn.close()
        if not row:
            return jsonify({'error': 'User not found'}), 404
        avatar_url = _avatar_url(row['avatar_filename'])
        return jsonify({'username': row['username'], 'avatar_url': avatar_url,
                        'display_name': row['display_name'] or row['username'],
                        'display_name_next_change': _next_name_change(row['display_name_changed_at'])}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


# --- Display name (shown on the feed and leaderboard) ---
# The username stays the login name, cookie and upload folder; only this changes.
DISPLAY_NAME_MAX = 30
DISPLAY_NAME_COOLDOWN_DAYS = 30


def _next_name_change(changed_at):
    """ISO time the display name may next change, or None if it may change now."""
    if not changed_at:
        return None
    nxt = datetime.fromisoformat(changed_at) + timedelta(days=DISPLAY_NAME_COOLDOWN_DAYS)
    return nxt.isoformat() if nxt > datetime.now(timezone.utc) else None


def _clean_display_name(raw) -> str:
    # One line: no control or invisible formatting characters, spaces collapsed.
    text = ''.join(ch for ch in str(raw or '') if unicodedata.category(ch)[0] != 'C')
    return ' '.join(text.split())


@app.route('/profile/display_name', methods=['PUT'])
def set_display_name():
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    name = _clean_display_name((request.get_json(silent=True) or {}).get('display_name'))
    if len(name) > DISPLAY_NAME_MAX:
        return jsonify({'error': f'Keep it to {DISPLAY_NAME_MAX} characters.'}), 400
    conn = get_conn()
    conn.isolation_level = None
    try:
        conn.execute('BEGIN IMMEDIATE')
        try:
            row = conn.execute('SELECT username, display_name, display_name_changed_at FROM users WHERE id = ?',
                               (user_id,)).fetchone()
            if not row:
                conn.execute('ROLLBACK')
                return jsonify({'error': 'User not found'}), 404
            username, current, changed_at = row
            # Empty, or the username itself, means "show my username".
            new = None if not name or name.lower() == username.lower() else name
            if new == current:
                conn.execute('ROLLBACK')
                return jsonify({'display_name': current or username,
                                'display_name_next_change': _next_name_change(changed_at)}), 200
            wait = _next_name_change(changed_at)
            if wait:
                conn.execute('ROLLBACK')
                return jsonify({'error': f'You can change your name once every {DISPLAY_NAME_COOLDOWN_DAYS} days.',
                                'display_name_next_change': wait}), 429
            # Nobody may take a name someone else is shown as or signs in with.
            if new and conn.execute(
                    'SELECT 1 FROM users WHERE id != ? AND (lower(username) = lower(?) '
                    'OR lower(display_name) = lower(?))', (user_id, new, new)).fetchone():
                conn.execute('ROLLBACK')
                return jsonify({'error': 'That name is taken.'}), 409
            now = datetime.now(timezone.utc).isoformat()
            conn.execute('UPDATE users SET display_name = ?, display_name_changed_at = ? WHERE id = ?',
                         (new, now, user_id))
            conn.execute('COMMIT')
        except Exception:
            conn.execute('ROLLBACK')
            raise
        return jsonify({'display_name': new or username,
                        'display_name_next_change': _next_name_change(now)}), 200
    finally:
        conn.close()


@app.route('/profile/avatar', methods=['POST'])
def upload_avatar():
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401

    username = request.headers.get('X-Think-Tank-User', 'unknown').strip().lower()

    if 'file' not in request.files:
        return jsonify({'error': 'No file provided'}), 400

    file = request.files['file']
    if not file.filename:
        return jsonify({'error': 'Empty filename'}), 400

    content_type = file.content_type or ''
    heic = is_heic(file.filename, content_type)
    if not (content_type.startswith('image/') or heic):
        return jsonify({'error': 'Only images allowed'}), 400

    ext_map = {'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif'}
    # HEIC avatars are stored as JPEG so every browser can show them.
    ext = 'jpg' if heic else ext_map.get(content_type, 'jpg')
    filename = f"{username}.{ext}"
    filepath = os.path.join('uploads', 'avatars', filename)
    os.makedirs(os.path.dirname(filepath), exist_ok=True)

    try:
        if heic and HEIC_SUPPORTED:
            raw = filepath + '.heic'
            file.save(raw)
            try:
                uploaded_bytes = os.path.getsize(raw)
                convert_heic_to_jpeg(raw, filepath)
            finally:
                os.remove(raw)
        else:
            file.save(filepath)
            uploaded_bytes = os.path.getsize(filepath)
        try:
            _shrink_avatar(filepath)
        except Exception:
            app.logger.exception('avatar resize failed; keeping the original')
        conn = get_conn()
        cursor = conn.cursor()
        cursor.execute('UPDATE users SET avatar_filename = ? WHERE id = ?', (filename, user_id))
        conn.commit()
        conn.close()
        avatar_url = _avatar_url(filename)
        g.uploaded_file_bytes = uploaded_bytes
        return jsonify({'avatar_url': avatar_url}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


# --- Categories API ---

@app.route('/categories', methods=['GET'])
def list_categories():
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    try:
        conn = get_conn()
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()
        cursor.execute(
            'SELECT id, name, color, sort_order FROM categories WHERE user_id = ? ORDER BY sort_order',
            (user_id,)
        )
        categories = [dict(row) for row in cursor.fetchall()]
        conn.close()
        return jsonify({'categories': categories}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/categories', methods=['POST'])
def create_category():
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    data = request.get_json()
    name = data.get('name', '').strip()
    color = data.get('color', '#71717a')

    if not name:
        return jsonify({'error': 'Name is required.'}), 400

    try:
        conn = get_conn()
        cursor = conn.cursor()
        cursor.execute('SELECT MAX(sort_order) FROM categories WHERE user_id = ?', (user_id,))
        max_order = cursor.fetchone()[0] or 0

        cursor.execute(
            'INSERT INTO categories (name, color, sort_order, user_id) VALUES (?, ?, ?, ?)',
            (name, color, max_order + 1, user_id)
        )
        cat_id = cursor.lastrowid
        conn.commit()
        conn.close()
        return jsonify({'id': cat_id, 'message': 'Category created.'}), 201
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/categories/<int:cat_id>', methods=['PATCH'])
def update_category(cat_id):
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    data = request.get_json()
    try:
        conn = get_conn()
        cursor = conn.cursor()

        updates = []
        values = []
        if 'name' in data:
            updates.append('name = ?')
            values.append(data['name'])
        if 'color' in data:
            updates.append('color = ?')
            values.append(data['color'])

        if not updates:
            conn.close()
            return jsonify({'error': 'No fields to update.'}), 400

        values.extend([cat_id, user_id])
        cursor.execute(f"UPDATE categories SET {', '.join(updates)} WHERE id = ? AND user_id = ?", values)

        if cursor.rowcount == 0:
            conn.close()
            return jsonify({'error': 'Category not found.'}), 404

        conn.commit()
        conn.close()
        return jsonify({'message': 'Category updated.'}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/categories/<int:cat_id>', methods=['DELETE'])
def delete_category(cat_id):
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    try:
        conn = get_conn()
        cursor = conn.cursor()

        cursor.execute("SELECT id FROM categories WHERE name = 'Misc' AND user_id = ?", (user_id,))
        misc_row = cursor.fetchone()
        misc_id = misc_row[0] if misc_row else None

        if misc_id:
            cursor.execute(
                'UPDATE ideas SET category_id = ? WHERE category_id = ? AND user_id = ?',
                (misc_id, cat_id, user_id)
            )

        cursor.execute('DELETE FROM categories WHERE id = ? AND user_id = ?', (cat_id, user_id))

        if cursor.rowcount == 0:
            conn.close()
            return jsonify({'error': 'Category not found.'}), 404

        conn.commit()
        conn.close()
        return jsonify({'message': 'Category deleted.'}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


# --- Tags ---
# Tags layer on top of categories: a category is one broad bucket per idea,
# tags are many labels marking what's important about it. See
# docs/superpowers/specs/2026-08-07-tags-design.md.

DEFAULT_TAG_COLOR = '#71717a'


def _validate_tag_ids(cursor, user_id: int, raw) -> list[int] | None:
    """Coerce a client-supplied tag_ids list to ints the user actually owns.

    Returns None when any id is unknown or belongs to someone else — callers
    turn that into a 400 and write nothing. Rejecting the whole request rather
    than silently dropping bad ids means a client bug surfaces immediately
    instead of producing quietly wrong tag sets.
    """
    if not raw:
        return []
    try:
        ids = {int(t) for t in raw}
    except (TypeError, ValueError):
        return None
    placeholders = ','.join('?' * len(ids))
    cursor.execute(
        f'SELECT id FROM tags WHERE id IN ({placeholders}) AND user_id = ?',
        (*ids, user_id)
    )
    owned = {row[0] for row in cursor.fetchall()}
    if owned != ids:
        return None
    return sorted(ids)


@app.route('/tags', methods=['GET'])
def list_tags():
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    try:
        conn = get_conn()
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()
        # LEFT JOIN so a tag with no ideas still comes back, with a count of 0.
        cursor.execute('''
            SELECT t.id, t.name, t.color, t.sort_order,
                   COUNT(it.idea_id) as idea_count
            FROM tags t
            LEFT JOIN idea_tags it ON it.tag_id = t.id
            WHERE t.user_id = ?
            GROUP BY t.id
            ORDER BY t.sort_order, t.id
        ''', (user_id,))
        tags = [dict(row) for row in cursor.fetchall()]
        conn.close()
        return jsonify({'tags': tags}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/tags', methods=['POST'])
def create_tag():
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    data = request.get_json(silent=True) or {}
    name = (data.get('name') or '').strip()
    color = (data.get('color') or DEFAULT_TAG_COLOR).strip()
    if not name:
        return jsonify({'error': 'Name is required.'}), 400

    try:
        conn = get_conn()
        cursor = conn.cursor()
        cursor.execute('SELECT MAX(sort_order) FROM tags WHERE user_id = ?', (user_id,))
        max_order = cursor.fetchone()[0]
        sort_order = 0 if max_order is None else max_order + 1
        try:
            cursor.execute(
                'INSERT INTO tags (name, color, sort_order, user_id) VALUES (?, ?, ?, ?)',
                (name, color, sort_order, user_id)
            )
        except sqlite3.IntegrityError:
            # UNIQUE(user_id, name) — the only constraint that can fire here.
            conn.close()
            return jsonify({'error': 'That tag already exists.'}), 409
        tag_id = cursor.lastrowid
        conn.commit()
        conn.close()
        return jsonify({
            'id': tag_id,
            'name': name,
            'color': color,
            'sort_order': sort_order,
            'idea_count': 0,
        }), 201
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/tags/<int:tag_id>', methods=['PATCH'])
def update_tag(tag_id):
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    data = request.get_json(silent=True) or {}

    updates = []
    values = []
    if 'name' in data:
        name = (data.get('name') or '').strip()
        if not name:
            return jsonify({'error': 'Name is required.'}), 400
        updates.append('name = ?')
        values.append(name)
    if 'color' in data:
        updates.append('color = ?')
        values.append((data.get('color') or DEFAULT_TAG_COLOR).strip())
    if 'sort_order' in data:
        # Value appended before the clause so a bad int can bail out without
        # leaving a dangling 'sort_order = ?' in the SQL.
        try:
            values.append(int(data['sort_order']))
        except (TypeError, ValueError):
            return jsonify({'error': 'Invalid sort_order.'}), 400
        updates.append('sort_order = ?')

    if not updates:
        return jsonify({'error': 'No fields to update.'}), 400

    try:
        conn = get_conn()
        cursor = conn.cursor()
        values.extend([tag_id, user_id])
        try:
            cursor.execute(
                f"UPDATE tags SET {', '.join(updates)} WHERE id = ? AND user_id = ?",
                values
            )
        except sqlite3.IntegrityError:
            conn.close()
            return jsonify({'error': 'That tag already exists.'}), 409
        if cursor.rowcount == 0:
            conn.close()
            return jsonify({'error': 'Tag not found.'}), 404
        conn.commit()
        conn.close()
        return jsonify({'message': 'Tag updated.'}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/tags/<int:tag_id>', methods=['DELETE'])
def delete_tag(tag_id):
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    try:
        conn = get_conn()
        cursor = conn.cursor()
        # ON DELETE CASCADE clears idea_tags. Ideas are never touched — see the
        # "nothing disappears" principle in CLAUDE.md.
        cursor.execute('DELETE FROM tags WHERE id = ? AND user_id = ?', (tag_id, user_id))
        if cursor.rowcount == 0:
            conn.close()
            return jsonify({'error': 'Tag not found.'}), 404
        conn.commit()
        conn.close()
        return jsonify({'message': 'Tag deleted.'}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/ideas/<int:idea_id>/tags', methods=['PUT'])
def set_idea_tags(idea_id):
    """Replace an idea's entire tag set.

    Replace-whole-set rather than add/remove endpoints because the UI is a
    toggle row that always knows the complete desired state. One idempotent
    call can't leave the half-applied state two racing toggles would produce.
    """
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401
    data = request.get_json(silent=True) or {}

    try:
        conn = get_conn()
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()

        cursor.execute(
            'SELECT id FROM ideas WHERE id = ? AND user_id = ?', (idea_id, user_id)
        )
        if cursor.fetchone() is None:
            conn.close()
            return jsonify({'error': 'Idea not found.'}), 404

        tag_ids = _validate_tag_ids(cursor, user_id, data.get('tag_ids'))
        if tag_ids is None:
            conn.close()
            return jsonify({'error': 'Unknown tag.'}), 400

        cursor.execute('DELETE FROM idea_tags WHERE idea_id = ?', (idea_id,))
        if tag_ids:
            cursor.executemany(
                'INSERT INTO idea_tags (idea_id, tag_id) VALUES (?, ?)',
                [(idea_id, t) for t in tag_ids]
            )
        conn.commit()

        tags = _tags_for_ideas(cursor, [idea_id]).get(idea_id, [])
        conn.close()
        return jsonify({'tags': tags}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


# YouTube Music downloads (music.py). Imported last: it reads helpers above.
from music import bp as _music_bp  # noqa: E402
app.register_blueprint(_music_bp)
from covers import bp as _covers_bp  # noqa: E402  album covers on audio
app.register_blueprint(_covers_bp)
app.register_blueprint(stickers.bp)
from previews import bp as _previews_bp  # noqa: E402
app.register_blueprint(_previews_bp)
from public_links import bp as _public_links_bp  # noqa: E402
app.register_blueprint(_public_links_bp)

# The Library tab (library.py).
from library import bp as _library_bp  # noqa: E402
app.register_blueprint(_library_bp)


if __name__ == '__main__':
    app.run(host='0.0.0.0', port=6000)
