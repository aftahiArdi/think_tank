import sqlite3
import json
import hmac
import os
import random
import re
import threading
import time
import numpy as np
import bcrypt as _bcrypt
from flask import Flask, request, jsonify, send_from_directory
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

# OpenAI client for Whisper transcription. Imported lazily at module load so a
# missing API key doesn't crash the rest of the app — the /transcribe endpoint
# checks `_openai_client` before use and returns a clear error if unconfigured.
try:
    from openai import OpenAI as _OpenAI  # type: ignore
    _openai_key = os.environ.get("OPENAI_API_KEY")
    _openai_client = _OpenAI(api_key=_openai_key) if _openai_key else None
except Exception:
    _openai_client = None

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
    # discard them — backfill_embeddings.py regenerates everything locally.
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


def init_db():
    conn = sqlite3.connect('notes.db')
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

    # NOTE: Default category seeding removed — handled per-user by create_users.py

    conn.commit()
    conn.close()


# --- Flask App ---
init_db()
app = Flask(__name__)

# In-memory cache: username → user_id (populated on first request per username)
_user_id_cache: dict = {}


def get_conn():
    """Return a SQLite connection with performance-optimised settings."""
    conn = sqlite3.connect('notes.db')
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA cache_size=-16000")   # 16MB page cache per connection
    conn.execute("PRAGMA temp_store=MEMORY")   # temp tables in RAM
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def get_user_id():
    """Read username from X-Think-Tank-User header, return user_id or None."""
    username = request.headers.get('X-Think-Tank-User', '').strip().lower()
    if not username:
        return None
    if username in _user_id_cache:
        return _user_id_cache[username]
    conn = get_conn()
    cursor = conn.cursor()
    cursor.execute('SELECT id FROM users WHERE username = ?', (username,))
    row = cursor.fetchone()
    conn.close()
    user_id = row[0] if row else None
    if user_id:
        _user_id_cache[username] = user_id
    return user_id


# --- Internal key gate ---
# The X-Think-Tank-User header is only an identity *claim*. It is trusted when the
# caller also proves it is the Next.js frontend (which verified the login cookie)
# by sending the shared INTERNAL_API_KEY. Port 6000 is published on the LAN and
# tailnet, so without this anyone who can reach it could read or delete any
# user's notes just by naming them.
INTERNAL_API_KEY = os.environ.get('INTERNAL_API_KEY', '')

# Append-only capture endpoints used by clients that talk to :6000 directly
# (iOS Shortcut, MCP gateway) plus the legacy todo list. These stay reachable
# without the key; nothing here can read ideas back.
_OPEN_ENDPOINTS = frozenset({
    ('POST', '/add_note'),
    ('POST', '/add_todo'),
    ('GET', '/list_todos'),
    ('POST', '/complete_todo'),
    ('POST', '/delete_todo'),
    ('POST', '/ideas'),
    ('POST', '/upload'),
})


def _has_internal_key() -> bool:
    provided = request.headers.get('X-Internal-Key', '')
    return bool(INTERNAL_API_KEY) and hmac.compare_digest(
        provided.encode(), INTERNAL_API_KEY.encode()
    )


@app.before_request
def _require_internal_key():
    if request.endpoint is None:  # unknown path: let Flask answer 404 (health probes rely on it)
        return None
    if (request.method, request.path) in _OPEN_ENDPOINTS or _has_internal_key():
        return None
    return jsonify({'error': 'Unauthorized'}), 401


def _category_belongs_to(cursor, user_id: int, category_id) -> bool:
    """True when category_id is None or one of this user's own categories."""
    if category_id is None:
        return True
    cursor.execute(
        'SELECT 1 FROM categories WHERE id = ? AND user_id = ?', (category_id, user_id)
    )
    return cursor.fetchone() is not None


# --- Auth ---

# Failed logins per username inside a sliding window. In-memory is enough:
# gunicorn runs a single worker, and a restart clearing it is harmless.
LOGIN_MAX_FAILURES = 8
LOGIN_WINDOW_SECONDS = 600
_login_failures: dict = {}
_login_lock = threading.Lock()


def _login_blocked(username: str) -> bool:
    cutoff = time.monotonic() - LOGIN_WINDOW_SECONDS
    with _login_lock:
        recent = [t for t in _login_failures.get(username, []) if t > cutoff]
        if recent:
            _login_failures[username] = recent
        else:
            _login_failures.pop(username, None)
        return len(recent) >= LOGIN_MAX_FAILURES


def _record_login_failure(username: str) -> None:
    with _login_lock:
        if len(_login_failures) > 10000:  # bound memory under a username spray
            _login_failures.clear()
        _login_failures.setdefault(username, []).append(time.monotonic())


@app.route('/auth/login', methods=['POST'])
def login():
    data = request.get_json() or {}
    username = (data.get('username') or '').strip().lower()
    password = (data.get('password') or '')

    if not username or not password:
        return jsonify({'error': 'Missing username or password'}), 400

    if _login_blocked(username):
        return jsonify({'error': 'Too many attempts. Try again in a few minutes.'}), 429

    conn = get_conn()
    cursor = conn.cursor()
    cursor.execute('SELECT id, password_hash FROM users WHERE username = ?', (username,))
    row = cursor.fetchone()
    conn.close()

    if not row:
        _record_login_failure(username)
        return jsonify({'error': 'Invalid credentials'}), 401

    user_id, password_hash = row
    if not _bcrypt.checkpw(password.encode(), password_hash.encode()):
        _record_login_failure(username)
        return jsonify({'error': 'Invalid credentials'}), 401

    with _login_lock:
        _login_failures.pop(username, None)

    return jsonify({'username': username, 'user_id': user_id}), 200


# --- Legacy endpoints (iOS Shortcut / todo) ---

@app.route('/add_note', methods=['POST'])
def add_note():
    data = request.get_json()
    content = data.get('content')

    if not content:
        return jsonify({'error': 'Content is required.'}), 400

    conn = get_conn()
    cursor = conn.cursor()
    vancouver_time = datetime.now(VANCOUVER_TZ).strftime("%Y-%m-%d %H:%M:%S")
    cursor.execute('INSERT INTO ideas (content, timestamp) VALUES (?, ?)', (content, vancouver_time))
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
MAX_FILE_SIZE = 500 * 1024 * 1024  # 500MB

app.config['MAX_CONTENT_LENGTH'] = MAX_FILE_SIZE


def sanitize_filename(name):
    """Strip path separators and special chars, keep alphanumeric, hyphens, underscores, dots."""
    name = os.path.basename(name)
    name = re.sub(r'[^\w\-.]', '_', name)
    return name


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
                   i.latitude, i.longitude, i.location_name,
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
    if 'category_id' in row.keys() and row['category_id']:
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

        conn = get_conn()
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()

        # bm25() returns more-negative scores for better matches, so plain ASC
        # ordering puts the tightest match first.
        cursor.execute(f'''
            SELECT i.id, i.content, i.timestamp, i.media_type, i.has_media, i.starred,
                   i.category_id, i.latitude, i.longitude, i.location_name,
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
        WHERE user_id = ?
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
               i.latitude, i.longitude, i.location_name,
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
            WHERE user_id = ? AND timestamp < datetime('now', ?)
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
                   i.latitude, i.longitude, i.location_name,
                   u.username as owner_username,
                   CASE WHEN sf.id IS NOT NULL THEN 1 ELSE 0 END as is_shared
            FROM ideas i
            LEFT JOIN users u ON i.user_id = u.id
            LEFT JOIN shared_feed sf ON sf.idea_id = i.id
            WHERE i.user_id = ?
              AND i.timestamp < datetime('now', ?)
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
                   i.latitude, i.longitude, i.location_name,
                   u.username as owner_username,
                   CASE WHEN sf.id IS NOT NULL THEN 1 ELSE 0 END as is_shared
            FROM ideas i
            LEFT JOIN users u ON i.user_id = u.id
            LEFT JOIN shared_feed sf ON sf.idea_id = i.id
            WHERE i.user_id = ?
              AND strftime('%m-%d', i.timestamp) = strftime('%m-%d', 'now', 'localtime')
              AND date(i.timestamp) != date('now', 'localtime')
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
                       i.latitude, i.longitude, i.location_name,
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
                   i.latitude, i.longitude, i.location_name,
                   c.name as category_name, c.color as category_color,
                   u.username as owner_username,
                   CASE WHEN sf.id IS NOT NULL THEN 1 ELSE 0 END as is_shared
            FROM ideas i
            LEFT JOIN categories c ON i.category_id = c.id
            LEFT JOIN users u ON i.user_id = u.id
            LEFT JOIN shared_feed sf ON sf.idea_id = i.id
            WHERE i.user_id = ? AND i.starred = 1
            ORDER BY i.timestamp DESC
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

    try:
        conn = get_conn()
        cursor = conn.cursor()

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
                'INSERT INTO ideas (content, timestamp, category_id, user_id, latitude, longitude, client_id) '
                'VALUES (?, ?, ?, ?, ?, ?, ?)',
                (content, vancouver_time, category_id, user_id, latitude, longitude, client_id)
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

        # Fire-and-forget embedding so the idea becomes semantically findable.
        # Never blocks the capture response.
        threading.Thread(
            target=_embed_idea_async,
            args=(idea_id, content),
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
                   i.latitude, i.longitude, i.location_name,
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

        # Edited content makes the stored embedding stale. Re-embed off the
        # request path. Skipped when only category_id changed.
        if 'content' in data:
            threading.Thread(
                target=_embed_idea_async,
                args=(idea_id, data['content']),
                daemon=True,
            ).start()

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

        cursor.execute('SELECT id FROM ideas WHERE id = ? AND user_id = ?', (idea_id, user_id))
        if not cursor.fetchone():
            conn.close()
            return jsonify({'error': 'Idea not found.'}), 404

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
        cursor.execute('UPDATE ideas SET starred = ? WHERE id = ? AND user_id = ?', (int(starred), idea_id, user_id))
        if cursor.rowcount == 0:
            conn.close()
            return jsonify({'error': 'Idea not found.'}), 404
        conn.commit()

        cursor.execute('''
            SELECT i.id, i.content, i.timestamp, i.media_type, i.has_media, i.starred, i.category_id,
                   c.name as category_name, c.color as category_color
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
            'category': {'id': row['category_id'], 'name': row['category_name'], 'color': row['category_color']} if row['category_id'] else None,
            'media': media,
        }), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


# Cached embedding matrix. Rebuilt lazily on first search and after any write.
# Safe as module state because gunicorn runs a single worker (see CLAUDE.md).
_embed_cache = None  # tuple[np.ndarray (N, D), list[int] ids, list[int] user_ids] | None
_embed_cache_lock = threading.Lock()


def _invalidate_embedding_cache():
    """Drop the cached matrix so the next search reloads from SQLite.

    Reloading all 2461 vectors costs ~50ms and happens at most once per capture,
    off the request path. Chosen over in-place appends because it cannot drift
    out of sync with the database.
    """
    global _embed_cache
    with _embed_cache_lock:
        _embed_cache = None


def _load_embedding_matrix():
    """Return (matrix, ids, user_ids), loading from SQLite on a cold cache.

    Returns (None, [], []) when no idea has an embedding yet — the caller must
    treat that as "no semantic results", not an error.
    """
    global _embed_cache
    with _embed_cache_lock:
        if _embed_cache is not None:
            return _embed_cache

        conn = get_conn()
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()
        cursor.execute(
            'SELECT id, user_id, embedding FROM ideas '
            'WHERE embedding IS NOT NULL ORDER BY id'
        )
        rows = cursor.fetchall()
        conn.close()

        if not rows:
            _embed_cache = (None, [], [])
            return _embed_cache

        matrix = _unpack_embeddings([r['embedding'] for r in rows])
        ids = [r['id'] for r in rows]
        user_ids = [r['user_id'] for r in rows]
        _embed_cache = (matrix, ids, user_ids)
        return _embed_cache


SEMANTIC_SIMILARITY_FLOOR = 0.35


@app.route('/search', methods=['POST'])
def semantic_search():
    """Find ideas by meaning rather than wording.

    Degrades to an empty result set — never a non-200 — whenever the local
    embedding service is unavailable, so the text search sitting above these
    results in the UI is never affected by an Ollama problem.
    """
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401

    data = request.get_json(silent=True) or {}
    query = (data.get('query') or '').strip()
    if not query:
        return jsonify({'results': []}), 200

    try:
        limit = int(data.get('limit', 10))
    except (TypeError, ValueError):
        limit = 10
    limit = max(1, min(limit, 50))

    exclude_ids = set()
    for raw in (data.get('exclude_ids') or []):
        try:
            exclude_ids.add(int(raw))
        except (TypeError, ValueError):
            continue

    # Restrict the candidate set to one tag. Resolved to an id set up front so
    # the scoring loop below stays a plain membership check against the
    # in-memory matrix — no extra query per candidate.
    tag_filter_ids = None
    if data.get('tag_id') is not None:
        try:
            tag_id = int(data['tag_id'])
        except (TypeError, ValueError):
            return jsonify({'results': []}), 200
        conn = get_conn()
        rows = conn.execute(
            'SELECT it.idea_id FROM idea_tags it JOIN tags t ON t.id = it.tag_id '
            'WHERE it.tag_id = ? AND t.user_id = ?',
            (tag_id, user_id),
        ).fetchall()
        conn.close()
        tag_filter_ids = {r[0] for r in rows}
        if not tag_filter_ids:
            return jsonify({'results': []}), 200

    matrix, ids, user_ids = _load_embedding_matrix()
    if matrix is None:
        return jsonify({'results': []}), 200

    try:
        query_vec = np.frombuffer(_pack_embedding(_ollama_embed([query])[0]), dtype=np.float32)
    except Exception as e:
        app.logger.warning(f'Semantic search unavailable: {e}')
        return jsonify({'results': []}), 200

    if query_vec.shape[0] != matrix.shape[1]:
        app.logger.warning(
            f'Embedding dimension mismatch: query {query_vec.shape[0]} vs stored '
            f'{matrix.shape[1]}. Re-run backfill_embeddings.py.'
        )
        return jsonify({'results': []}), 200

    # Both sides are L2-normalized at pack time, so the dot product IS cosine.
    scores = matrix @ query_vec

    candidates = []
    for pos, score in enumerate(scores):
        if user_ids[pos] != user_id:
            continue
        if ids[pos] in exclude_ids:
            continue
        if tag_filter_ids is not None and ids[pos] not in tag_filter_ids:
            continue
        if float(score) < SEMANTIC_SIMILARITY_FLOOR:
            continue
        candidates.append((float(score), ids[pos]))

    candidates.sort(reverse=True)
    top = candidates[:limit]
    if not top:
        return jsonify({'results': []}), 200

    top_ids = [i for _, i in top]
    score_by_id = {i: s for s, i in top}

    conn = get_conn()
    conn.row_factory = sqlite3.Row
    cursor = conn.cursor()
    placeholders = ','.join('?' * len(top_ids))
    cursor.execute(f'''
        SELECT i.id, i.content, i.timestamp, i.media_type, i.has_media, i.starred,
               i.category_id, i.latitude, i.longitude, i.location_name,
               c.name as category_name, c.color as category_color,
               u.username as owner_username,
               CASE WHEN sf.id IS NOT NULL THEN 1 ELSE 0 END as is_shared
        FROM ideas i
        LEFT JOIN categories c ON i.category_id = c.id
        LEFT JOIN users u ON i.user_id = u.id
        LEFT JOIN shared_feed sf ON sf.idea_id = i.id
        WHERE i.id IN ({placeholders})
    ''', top_ids)
    rows = cursor.fetchall()

    media_by_idea = {}
    cursor.execute(
        f'SELECT id, idea_id, filename, original_name, media_type, file_size '
        f'FROM idea_media WHERE idea_id IN ({placeholders})',
        top_ids
    )
    for m in cursor.fetchall():
        media_by_idea.setdefault(m['idea_id'], []).append({
            'id': m['id'],
            'filename': m['filename'],
            'media_type': m['media_type'],
            'file_size': m['file_size'],
            'url': f"/api/flask/uploads/{m['filename']}"
        })

    tags_by_idea = _tags_for_ideas(cursor, top_ids)
    conn.close()

    by_id = {}
    for row in rows:
        item = _serialize_idea(
            row,
            media_by_idea.get(row['id'], []),
            tags_by_idea.get(row['id'], []),
        )
        item['similarity'] = score_by_id[row['id']]
        by_id[row['id']] = item

    # Preserve similarity ordering — the IN () query returns rows in rowid order.
    results = [by_id[i] for i in top_ids if i in by_id]
    return jsonify({'results': results}), 200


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

    import mimetypes
    content_type = file.content_type or ''
    if not content_type or content_type == 'application/octet-stream':
        guessed, _ = mimetypes.guess_type(file.filename)
        content_type = guessed or ''

    if not any(content_type.startswith(p) for p in ALLOWED_MIME_PREFIXES):
        return jsonify({'error': f'File type not allowed: {content_type or "unknown"}'}), 400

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
        file_size = os.path.getsize(filepath)

        if file.filename == 'sketch.png':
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

        return jsonify({
            'id': media_id,
            'filename': stored_filename,
            'url': f'/api/flask/uploads/{stored_filename}'
        }), 201
    except Exception:
        app.logger.exception('upload failed')
        return jsonify({'error': 'Upload failed.'}), 500


@app.route('/transcribe', methods=['POST'])
def transcribe_audio():
    if _openai_client is None:
        return jsonify({'error': 'Transcription not configured.'}), 503

    data = request.get_json(silent=True) or {}
    idea_id = data.get('idea_id')
    if not idea_id:
        return jsonify({'error': 'idea_id is required.'}), 400

    user_id = get_user_id()

    conn = get_conn()
    cursor = conn.cursor()
    cursor.execute('SELECT user_id, content FROM ideas WHERE id = ?', (idea_id,))
    row = cursor.fetchone()
    if not row or row[0] != user_id:
        conn.close()
        return jsonify({'error': 'Idea not found.'}), 404
    current_content = row[1] or ''

    cursor.execute(
        "SELECT filename FROM idea_media WHERE idea_id = ? AND media_type = 'audio' ORDER BY id DESC LIMIT 1",
        (idea_id,),
    )
    mrow = cursor.fetchone()
    if not mrow:
        conn.close()
        return jsonify({'error': 'No audio attached to this idea.'}), 404

    filepath = os.path.join('uploads', mrow[0])
    if not os.path.exists(filepath):
        conn.close()
        return jsonify({'error': 'Audio file missing on disk.'}), 404

    try:
        with open(filepath, 'rb') as f:
            result = _openai_client.audio.transcriptions.create(
                model='whisper-1',
                file=f,
            )
        text = (getattr(result, 'text', '') or '').strip()
    except Exception as e:
        conn.close()
        return jsonify({'error': f'Transcription failed: {e}'}), 500

    if not text:
        conn.close()
        return jsonify({'error': 'Empty transcription.'}), 500

    if current_content.strip():
        new_content = f"{current_content}\n\n{text}"
    else:
        new_content = text

    cursor.execute('UPDATE ideas SET content = ? WHERE id = ?', (new_content, idea_id))
    conn.commit()
    conn.close()

    threading.Thread(
        target=_embed_idea_async,
        args=(idea_id, new_content),
        daemon=True,
    ).start()

    return jsonify({'id': idea_id, 'content': new_content, 'transcription': text}), 200


# --- Daily-summary job state machine ---
# One job per (user_id, date_str). States and the only legal transitions:
#
#   idle ──start──▶ PENDING ──success──▶ idle     (row written to daily_summaries)
#                      │
#                      └────failure──▶ FAILED ──read by GET, or a new start──▶ idle/PENDING
#
# "idle" is the absence of an entry. Every transition goes through the three
# functions below, so a job can never be started twice or left half-recorded.
SUMMARY_PENDING = 'pending'
SUMMARY_FAILED = 'failed'


class SummaryJobs:
    """The state machine above, and nothing else: no threads, no I/O. Keeping it
    free of side effects is what lets verify_machines.py explore every
    interleaving of requests and workers against this exact class."""

    def __init__(self):
        self._lock = threading.Lock()
        self._jobs: dict = {}  # key -> (state, error_message | None)

    def start(self, key) -> bool:
        """idle|FAILED -> PENDING. False (no change) if already PENDING: the
        caller must then NOT launch a worker."""
        with self._lock:
            if self._jobs.get(key, (None, None))[0] == SUMMARY_PENDING:
                return False
            self._jobs[key] = (SUMMARY_PENDING, None)
            return True

    def finish(self, key, error: str | None = None) -> None:
        """PENDING -> idle on success, PENDING -> FAILED when an error is given."""
        with self._lock:
            if error is None:
                self._jobs.pop(key, None)
            else:
                self._jobs[key] = (SUMMARY_FAILED, error)

    def poll(self, key) -> tuple:
        """(state, error) for the client. Reading FAILED consumes it
        (FAILED -> idle) so an error is reported exactly once."""
        with self._lock:
            state, error = self._jobs.get(key, (None, None))
            if state == SUMMARY_FAILED:
                self._jobs.pop(key, None)
        return state, error


_summary_jobs = SummaryJobs()


def _start_summary_job(user_id, date_str, prompt, model, idea_count) -> bool:
    """Launch the worker iff the machine allows it. Returns False (and does
    nothing) if a job for this user and date is already running."""
    if not _summary_jobs.start((user_id, date_str)):
        return False
    threading.Thread(
        target=_run_summary_job,
        args=(user_id, date_str, prompt, model, idea_count),
        daemon=True,
    ).start()
    return True


def _finish_summary_job(key, error: str | None = None) -> None:
    _summary_jobs.finish(key, error)


def _poll_summary_job(key) -> tuple:
    return _summary_jobs.poll(key)


def _build_summary_prompt(ideas_blob: str, moods_blob: str = '') -> str:
    """Build the Ollama prompt for daily summaries. Optimised for small models
    (llama3.2:3b) — one-shot example, explicit structure, low instruction density."""
    mood_section = f"\nMood check-ins:\n{moods_blob}\n" if moods_blob else ""
    return (
        "You are summarizing someone's personal journal entries from one day.\n\n"
        "Rules:\n"
        "1. Write exactly 2-3 sentences in second person ('you').\n"
        "2. Describe what happened — activities, thoughts, conversations, and events — in the order they occurred.\n"
        "3. If mood check-ins are provided, weave the moods in as facts ('you were feeling stressed around 2pm').\n"
        "4. Do NOT interpret, analyse, or connect the dots. Do not say what something 'helped with', "
        "'contributed to', or 'reflects'. Just describe what occurred.\n"
        "5. Only describe what is literally written. Do not invent or assume anything. "
        "Never say something is 'about' a person or topic unless those exact words appear in the entry — "
        "if a name or thing appears in an entry, say it appeared or was mentioned, not that the entry was 'about' it.\n"
        "6. No headings, no bullet points, no preamble. Just the paragraph.\n\n"
        "Example input:\n"
        "Ideas:\n"
        "- [09:15] woke up feeling decent, had coffee\n"
        "- [11:30] meeting with tom about the project timeline, we agreed to push it back a week\n"
        "- [14:00] feeling anxious about the deadline still\n"
        "- [20:00] went for a run, cleared my head\n\n"
        "Mood check-ins:\n"
        "- [09:00] Slightly Pleasant · Hopeful\n"
        "- [14:00] Unpleasant · Stressed\n"
        "- [20:30] Pleasant · Relieved\n\n"
        "Example output:\n"
        "You started the day hopeful with coffee, then had a meeting with Tom mid-morning where you agreed to push the project timeline back a week. "
        "By the afternoon you were anxious and in a stressed mood, but you ended the day with a run.\n\n"
        f"Now summarize this day:\n\nIdeas:\n{ideas_blob}{mood_section}"
    )


def _run_summary_job(user_id, date_str, prompt, model, idea_count):
    key = (user_id, date_str)
    try:
        summary = _ollama_chat(prompt, model)
        if not summary:
            _finish_summary_job(key, 'Empty summary.')
            return
        conn = get_conn()
        try:
            cursor = conn.cursor()
            created_at = datetime.now(VANCOUVER_TZ).strftime('%Y-%m-%d %H:%M:%S')
            cursor.execute(
                'INSERT OR REPLACE INTO daily_summaries (user_id, date, content, idea_count, model, created_at) VALUES (?, ?, ?, ?, ?, ?)',
                (user_id, date_str, summary, idea_count, model, created_at),
            )
            conn.commit()
        finally:
            conn.close()
        _finish_summary_job(key)
    except Exception as e:
        _finish_summary_job(key, str(e))


def _ollama_chat(prompt: str, model: str) -> str:
    """Call local Ollama /api/chat and return the assistant's text.
    Raises RuntimeError on any transport/parse failure."""
    import urllib.request
    import urllib.error
    url = os.environ.get('OLLAMA_URL', 'http://ollama:11434').rstrip('/') + '/api/chat'
    payload = json.dumps({
        'model': model,
        'messages': [{'role': 'user', 'content': prompt}],
        'stream': False,
        # Keep model resident for 30 min after each call — avoids the cold-start
        # penalty (model weights take ~15-30s to load into RAM on CPU) when the
        # user hits the summary button twice in one session.
        'keep_alive': '30m',
        'options': {'temperature': 0.5, 'num_ctx': 4096},
    }).encode('utf-8')
    req = urllib.request.Request(url, data=payload, headers={'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=580) as resp:
            body = json.loads(resp.read().decode('utf-8'))
    except urllib.error.HTTPError as e:
        raise RuntimeError(f'Ollama HTTP {e.code}: {e.read().decode("utf-8", "ignore")[:200]}')
    except Exception as e:
        raise RuntimeError(f'Ollama request failed: {e}')
    msg = (body.get('message') or {}).get('content') or ''
    return msg.strip()


def _ollama_embed(texts: list[str]) -> list[list[float]]:
    """Embed a batch of texts with the local Ollama embedding model.

    Batching matters for the backfill — one HTTP round trip per idea across 2461
    ideas would dominate the runtime. Raises RuntimeError on any transport or
    parse failure; callers decide how to degrade.
    """
    import urllib.request
    import urllib.error
    url = os.environ.get('OLLAMA_URL', 'http://ollama:11434').rstrip('/') + '/api/embed'
    model = os.environ.get('OLLAMA_EMBED_MODEL', 'nomic-embed-text')
    payload = json.dumps({
        'model': model,
        'input': texts,
        # Keep the model resident so back-to-back searches don't pay the ~5s
        # cold-load penalty on CPU.
        'keep_alive': '30m',
    }).encode('utf-8')
    req = urllib.request.Request(url, data=payload, headers={'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            body = json.loads(resp.read().decode('utf-8'))
    except urllib.error.HTTPError as e:
        raise RuntimeError(f'Ollama embed HTTP {e.code}: {e.read().decode("utf-8", "ignore")[:200]}')
    except Exception as e:
        raise RuntimeError(f'Ollama embed request failed: {e}')
    vectors = body.get('embeddings')
    if not vectors or len(vectors) != len(texts):
        raise RuntimeError(f'Ollama embed returned {len(vectors or [])} vectors for {len(texts)} inputs')
    return vectors


def _pack_embedding(vec) -> bytes:
    """L2-normalize and pack as float32 bytes.

    Normalizing at write time makes cosine similarity a plain dot product at
    query time — no per-search division, no stored norms.
    """
    arr = np.asarray(vec, dtype=np.float32)
    norm = float(np.linalg.norm(arr))
    if norm > 0:
        arr = arr / norm
    return arr.astype(np.float32).tobytes()


def _unpack_embeddings(blobs) -> np.ndarray:
    """Stack packed float32 blobs into an (N, D) matrix."""
    return np.stack([np.frombuffer(b, dtype=np.float32) for b in blobs])


def _embed_idea_async(idea_id: int, content: str):
    """Compute and store one idea's embedding. Runs in a daemon thread so a
    capture never waits on Ollama.

    Never raises: a failure here leaves the idea fully findable by text search,
    and backfill_embeddings.py picks up anything that was missed.
    """
    text = (content or '').strip()
    if not text:
        return
    try:
        vector = _ollama_embed([text])[0]
        conn = get_conn()
        cursor = conn.cursor()
        # `AND content = ?`: if the idea was edited again while Ollama was busy,
        # this vector is already stale. Drop it; the newer edit's thread wins
        # regardless of which one finishes last.
        cursor.execute(
            'UPDATE ideas SET embedding = ? WHERE id = ? AND content = ?',
            (_pack_embedding(vector), idea_id, content),
        )
        conn.commit()
        conn.close()
        _invalidate_embedding_cache()
    except Exception as e:
        app.logger.warning(f'Embedding idea {idea_id} failed: {e}')


def _auto_generate_summaries():
    """End-of-day auto-summary: at 11:59 PM Vancouver time, generate a summary
    for every user who captured ideas today but hasn't generated one yet."""
    import time
    while True:
        now = datetime.now(VANCOUVER_TZ)
        target = now.replace(hour=23, minute=59, second=0, microsecond=0)
        if now >= target:
            from datetime import timedelta
            target += timedelta(days=1)
        sleep_secs = (target - now).total_seconds()
        time.sleep(sleep_secs)

        date_str = datetime.now(VANCOUVER_TZ).strftime('%Y-%m-%d')
        model = os.environ.get('OLLAMA_MODEL', 'llama3.2:3b')
        try:
            conn = get_conn()
            cursor = conn.cursor()
            cursor.execute(
                "SELECT DISTINCT user_id FROM ideas WHERE timestamp LIKE ?",
                (f'{date_str}%',),
            )
            user_ids = [r['user_id'] for r in cursor.fetchall()]
            for uid in user_ids:
                cursor.execute(
                    'SELECT 1 FROM daily_summaries WHERE user_id = ? AND date = ?',
                    (uid, date_str),
                )
                if cursor.fetchone():
                    continue
                cursor.execute(
                    "SELECT content, timestamp FROM ideas WHERE user_id = ? AND timestamp LIKE ? ORDER BY timestamp ASC",
                    (uid, f'{date_str}%'),
                )
                rows = cursor.fetchall()
                if not rows:
                    continue
                lines = []
                for r in rows:
                    text = (r['content'] or '').strip()
                    if not text:
                        continue
                    time_part = (r['timestamp'] or '').split(' ')[1][:5] if ' ' in (r['timestamp'] or '') else ''
                    lines.append(f"- [{time_part}] {text}")
                if not lines:
                    continue
                ideas_blob = '\n'.join(lines)
                cursor.execute(
                    "SELECT mood_value, timestamp, label FROM moods WHERE user_id = ? AND timestamp LIKE ? ORDER BY timestamp ASC",
                    (uid, f'{date_str}%'),
                )
                mood_rows = cursor.fetchall()
                mood_lines = []
                for m in mood_rows:
                    time_part = (m['timestamp'] or '').split(' ')[1][:5] if ' ' in (m['timestamp'] or '') else ''
                    level = MOOD_LABELS.get(m['mood_value'], '')
                    descriptor = f" · {m['label']}" if m['label'] else ''
                    mood_lines.append(f"- [{time_part}] {level}{descriptor}")
                moods_blob = '\n'.join(mood_lines)
                prompt = _build_summary_prompt(ideas_blob, moods_blob)
                _start_summary_job(uid, date_str, prompt, model, len(rows))
            conn.close()
        except Exception as e:
            print(f"[auto-summary] Error: {e}")


_auto_summary_thread = threading.Thread(target=_auto_generate_summaries, daemon=True)
_auto_summary_thread.start()


@app.route('/summary/daily', methods=['POST'])
def daily_summary():
    user_id = get_user_id()
    if not user_id:
        return jsonify({'error': 'Unauthorized.'}), 401

    data = request.get_json(silent=True) or {}
    force = bool(data.get('force'))
    date_str = data.get('date') or datetime.now(VANCOUVER_TZ).strftime('%Y-%m-%d')

    conn = get_conn()
    cursor = conn.cursor()

    if not force:
        cursor.execute(
            'SELECT content, idea_count, created_at FROM daily_summaries WHERE user_id = ? AND date = ?',
            (user_id, date_str),
        )
        cached = cursor.fetchone()
        if cached:
            conn.close()
            return jsonify({
                'date': date_str,
                'summary': cached['content'],
                'idea_count': cached['idea_count'],
                'created_at': cached['created_at'],
                'cached': True,
            }), 200

    cursor.execute(
        "SELECT content, timestamp FROM ideas WHERE user_id = ? AND timestamp LIKE ? ORDER BY timestamp ASC",
        (user_id, f'{date_str}%'),
    )
    rows = cursor.fetchall()
    if not rows:
        conn.close()
        return jsonify({'error': 'No ideas for this date.'}), 404

    lines = []
    for r in rows:
        text = (r['content'] or '').strip()
        if not text:
            continue
        time_part = (r['timestamp'] or '').split(' ')[1][:5] if ' ' in (r['timestamp'] or '') else ''
        lines.append(f"- [{time_part}] {text}")
    ideas_blob = '\n'.join(lines)

    cursor.execute(
        "SELECT mood_value, timestamp, label FROM moods WHERE user_id = ? AND timestamp LIKE ? ORDER BY timestamp ASC",
        (user_id, f'{date_str}%'),
    )
    mood_rows = cursor.fetchall()
    mood_lines = []
    for m in mood_rows:
        time_part = (m['timestamp'] or '').split(' ')[1][:5] if ' ' in (m['timestamp'] or '') else ''
        level = MOOD_LABELS.get(m['mood_value'], '')
        descriptor = f" · {m['label']}" if m['label'] else ''
        mood_lines.append(f"- [{time_part}] {level}{descriptor}")
    moods_blob = '\n'.join(mood_lines)

    prompt = _build_summary_prompt(ideas_blob, moods_blob)

    model = os.environ.get('OLLAMA_MODEL', 'llama3.2:3b')
    conn.close()

    # Fire-and-forget: Ollama on CPU can take 30-120s, which exceeds the
    # gunicorn worker timeout. Run in a daemon thread and let the client poll
    # GET /summary/daily until the row appears.
    # No-op if one is already running for this date; either way the client polls.
    _start_summary_job(user_id, date_str, prompt, model, len(rows))

    return jsonify({
        'date': date_str,
        'status': 'pending',
        'idea_count': len(rows),
    }), 202


@app.route('/summary/daily/all', methods=['GET'])
def daily_summary_all():
    user_id = get_user_id()
    if not user_id:
        return jsonify({'error': 'Unauthorized.'}), 401
    conn = get_conn()
    cursor = conn.cursor()
    cursor.execute(
        'SELECT date, content, idea_count, created_at FROM daily_summaries WHERE user_id = ? ORDER BY date DESC',
        (user_id,),
    )
    rows = [
        {
            'date': r['date'],
            'summary': r['content'],
            'idea_count': r['idea_count'],
            'created_at': r['created_at'],
        }
        for r in cursor.fetchall()
    ]
    conn.close()
    return jsonify({'summaries': rows}), 200


@app.route('/summary/daily', methods=['GET'])
def daily_summary_get():
    user_id = get_user_id()
    if not user_id:
        return jsonify({'error': 'Unauthorized.'}), 401
    date_str = request.args.get('date') or datetime.now(VANCOUVER_TZ).strftime('%Y-%m-%d')
    conn = get_conn()
    cursor = conn.cursor()
    cursor.execute(
        'SELECT content, idea_count, created_at FROM daily_summaries WHERE user_id = ? AND date = ?',
        (user_id, date_str),
    )
    row = cursor.fetchone()
    conn.close()

    # Job state is reported alongside any stored summary. During a regenerate the
    # previous summary still exists, so "a row is present" does not mean "done":
    # the client must keep polling while `pending` is true.
    state, error = _poll_summary_job((user_id, date_str))
    body = {'date': date_str, 'summary': None}
    if row:
        body.update({
            'summary': row['content'],
            'idea_count': row['idea_count'],
            'created_at': row['created_at'],
            'cached': True,
        })
    if state == SUMMARY_PENDING:
        body['pending'] = True
    elif state == SUMMARY_FAILED:
        body['error'] = error
    return jsonify(body), 200


def _can_view_upload(filename: str) -> bool:
    """Avatars are visible to every signed-in user. Any other file must be
    attached to an idea the caller owns, or one that is on the shared feed."""
    if filename.startswith('avatars/'):
        return True
    user_id = get_user_id()
    if user_id is None:
        return False
    conn = get_conn()
    row = conn.execute(
        '''SELECT 1 FROM idea_media m
           JOIN ideas i ON i.id = m.idea_id
           LEFT JOIN shared_feed sf ON sf.idea_id = i.id
           WHERE m.filename = ? AND (i.user_id = ? OR sf.id IS NOT NULL)
           LIMIT 1''',
        (filename, user_id),
    ).fetchone()
    conn.close()
    return row is not None


@app.after_request
def _harden_upload_responses(response):
    # Uploaded files keep the name the client gave them, so one could be HTML or
    # SVG. nosniff + a sandbox CSP stop it running script on the app's origin if
    # opened directly; images/video/audio embedded in pages are unaffected.
    if request.path.startswith('/uploads/'):
        response.headers['X-Content-Type-Options'] = 'nosniff'
        response.headers['Content-Security-Policy'] = "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'"
    return response


@app.route('/uploads/<path:filename>')
def serve_upload(filename):
    if not _can_view_upload(filename):
        return jsonify({'error': 'Not found'}), 404
    return send_from_directory('uploads', filename)


# --- Thumbnails ---
# Cards show images at 80px and the detail page at phone width, but uploads are
# full-resolution phone photos (~650 KB avg). Serve resized WebP copies instead,
# generated once and cached on disk next to the originals.
THUMB_WIDTHS = (240, 1080)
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
                tmp = dest + '.tmp'
                im.save(tmp, 'WEBP', quality=78, method=4)
                os.replace(tmp, dest)  # atomic: readers never see a half-written file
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
        return send_from_directory('uploads', filename)
    return send_from_directory(
        os.path.dirname(path), os.path.basename(path), mimetype='image/webp', max_age=31536000,
    )


# --- Feed API ---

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
                   u.avatar_filename,
                   CASE WHEN fs.id IS NOT NULL THEN 1 ELSE 0 END as viewer_starred
            FROM shared_feed sf
            JOIN ideas i ON i.id = sf.idea_id
            JOIN users u ON u.id = sf.user_id
            LEFT JOIN feed_stars fs ON fs.idea_id = sf.idea_id AND fs.user_id = ?
            ORDER BY sf.shared_at DESC
        ''', (user_id,))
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
                    'media_type': m['media_type'],
                    'file_size': m['file_size'],
                    'url': f"/api/flask/uploads/{m['filename']}"
                })

        posts = []
        for row in rows:
            avatar_url = None
            if row['avatar_filename']:
                avatar_url = f"/api/flask/uploads/avatars/{row['avatar_filename']}"
            posts.append({
                'id': row['id'],
                'idea_id': row['idea_id'],
                'shared_at': row['shared_at'],
                'author': {
                    'username': row['author_username'],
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
                   u.avatar_filename,
                   CASE WHEN fs.id IS NOT NULL THEN 1 ELSE 0 END as viewer_starred
            FROM shared_feed sf
            JOIN ideas i ON i.id = sf.idea_id
            JOIN users u ON u.id = sf.user_id
            LEFT JOIN categories c ON i.category_id = c.id
            LEFT JOIN feed_stars fs ON fs.idea_id = sf.idea_id AND fs.user_id = ?
            WHERE sf.idea_id = ?
        ''', (user_id, idea_id))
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
            'media_type': m['media_type'],
            'file_size': m['file_size'],
            'url': f"/api/flask/uploads/{m['filename']}"
        } for m in cursor.fetchall()]

        avatar_url = None
        if row['avatar_filename']:
            avatar_url = f"/api/flask/uploads/avatars/{row['avatar_filename']}"

        conn.close()
        return jsonify({
            'id': row['id'],
            'content': row['content'],
            'timestamp': row['timestamp'],
            'media_type': row['media_type'] or 'text',
            'has_media': bool(row['has_media']),
            'shared_at': row['shared_at'],
            'author': {'username': row['author_username'], 'avatar_url': avatar_url},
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
        cursor.execute('SELECT id FROM shared_feed WHERE idea_id = ?', (idea_id,))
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
            SELECT sf.id, sf.idea_id, sf.user_id, sf.shared_at,
                   i.content,
                   u.username as author_username,
                   u.avatar_filename
            FROM feed_stars fs
            JOIN shared_feed sf ON sf.idea_id = fs.idea_id
            JOIN ideas i ON i.id = sf.idea_id
            JOIN users u ON u.id = sf.user_id
            WHERE fs.user_id = ?
            ORDER BY fs.starred_at DESC
        ''', (user_id,))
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
                    'media_type': m['media_type'],
                    'file_size': m['file_size'],
                    'url': f"/api/flask/uploads/{m['filename']}"
                })

        posts = []
        for row in rows:
            avatar_url = None
            if row['avatar_filename']:
                avatar_url = f"/api/flask/uploads/avatars/{row['avatar_filename']}"
            posts.append({
                'id': row['id'],
                'idea_id': row['idea_id'],
                'shared_at': row['shared_at'],
                'author': {'username': row['author_username'], 'avatar_url': avatar_url},
                'content': row['content'],
                'media': media_by_idea.get(row['idea_id'], []),
                'is_mine': row['user_id'] == user_id,
                'viewer_starred': True,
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
        cursor.execute('SELECT username, avatar_filename FROM users WHERE id = ?', (user_id,))
        row = cursor.fetchone()
        conn.close()
        if not row:
            return jsonify({'error': 'User not found'}), 404
        avatar_url = None
        if row['avatar_filename']:
            avatar_url = f"/api/flask/uploads/avatars/{row['avatar_filename']}"
        return jsonify({'username': row['username'], 'avatar_url': avatar_url}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500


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
    if not content_type.startswith('image/'):
        return jsonify({'error': 'Only images allowed'}), 400

    ext_map = {'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic'}
    ext = ext_map.get(content_type, 'jpg')
    filename = f"{username}.{ext}"
    filepath = os.path.join('uploads', 'avatars', filename)
    os.makedirs(os.path.dirname(filepath), exist_ok=True)

    try:
        file.save(filepath)
        conn = get_conn()
        cursor = conn.cursor()
        cursor.execute('UPDATE users SET avatar_filename = ? WHERE id = ?', (filename, user_id))
        conn.commit()
        conn.close()
        import time
        avatar_url = f"/api/flask/uploads/avatars/{filename}?v={int(time.time())}"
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


if __name__ == '__main__':
    app.run(host='0.0.0.0', port=6000)
