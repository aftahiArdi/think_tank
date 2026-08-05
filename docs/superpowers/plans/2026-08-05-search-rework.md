# Search Rework Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace Think Tank's broken search with one text field that instantly searches all 2461 ideas by text, plus a "related" section that finds ideas by meaning using local embeddings.

**Architecture:** SQLite FTS5 virtual table shadowing `ideas.content`, kept in sync by triggers, queried by a new `GET /ideas/search` and ranked with bm25. Semantic search replaces the stubbed `POST /search`: query text is embedded by the local Ollama container (`nomic-embed-text`), compared by dot product against a cached numpy matrix of normalized idea vectors. The frontend drops Fuse.js entirely and fetches both result sets on independent debounces.

**Tech Stack:** Flask, SQLite FTS5, numpy, Ollama (`nomic-embed-text`), Next.js 16 App Router, React 19, TypeScript, SWR (not used for search — plain fetch + debounce), pytest.

## Global Constraints

- **No user data leaves the machine.** Embeddings run against the local Ollama container only. Never add a hosted embedding API.
- Ollama config comes from `OLLAMA_URL` (default `http://ollama:11434`), already wired into the Flask container at `docker-compose.yml:15`.
- Embedding model: `nomic-embed-text`, **768 dimensions**, overridable via `OLLAMA_EMBED_MODEL`.
- Embeddings are stored as **normalized float32 BLOBs** in the existing `ideas.embedding` column. Never JSON.
- Semantic similarity floor: **0.35**. Text search must never be blocked or degraded by a semantic failure.
- Debounces: **150ms** for text search, **400ms** for semantic.
- All timestamps stay `America/Vancouver` formatted `YYYY-MM-DD HH:MM:SS`.
- No filter UI of any kind. One text field.
- `numpy` is the only new Python dependency. Fuse.js is removed.

---

### Task 1: FTS5 schema, triggers, and migration

**Files:**
- Modify: `app.py` (add `_ensure_search_schema` near the migration block ending at `app.py:153`; call it from `init_db`)
- Test: `test_search.py` (create)

**Interfaces:**
- Consumes: nothing
- Produces: `_ensure_search_schema(cursor)` — creates `ideas_fts` + 3 triggers, rebuilds the index, and nulls stale text embeddings. Idempotent. Called with an open `sqlite3.Cursor`.

- [ ] **Step 1: Write the failing test**

Create `test_search.py`:

```python
"""Tests for full-text and semantic search.

Covers the FTS5 index staying in sync via triggers, bm25 relevance ordering,
prefix matching for as-you-type, hostile query input, and graceful degradation
when the local Ollama embedding service is unreachable.
"""

import json
import os
import sqlite3
import sys

import pytest

sys.path.insert(0, os.path.dirname(__file__))

import app as flask_app


@pytest.fixture
def client(tmp_path, monkeypatch):
    db_path = str(tmp_path / "test.db")

    conn = sqlite3.connect(db_path)
    conn.execute(
        """CREATE TABLE ideas (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            content TEXT,
            timestamp DATETIME NOT NULL,
            embedding BLOB,
            media_type TEXT DEFAULT 'text',
            has_media INTEGER DEFAULT 0,
            starred INTEGER DEFAULT 0,
            category_id INTEGER,
            latitude REAL,
            longitude REAL,
            location_name TEXT,
            user_id INTEGER NOT NULL DEFAULT 1
        )"""
    )
    conn.execute("CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT, color TEXT)")
    conn.execute("CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT)")
    conn.execute("CREATE TABLE shared_feed (id INTEGER PRIMARY KEY, idea_id INTEGER)")
    conn.execute(
        """CREATE TABLE idea_media (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            idea_id INTEGER,
            filename TEXT,
            original_name TEXT,
            media_type TEXT,
            file_size INTEGER
        )"""
    )
    conn.execute("INSERT INTO users (id, username) VALUES (1, 'tester')")

    cur = conn.cursor()
    flask_app._ensure_search_schema(cur)
    conn.commit()
    conn.close()

    def make_conn():
        c = sqlite3.connect(db_path)
        c.row_factory = sqlite3.Row
        return c

    monkeypatch.setattr(flask_app, "get_conn", make_conn)
    monkeypatch.setattr(flask_app, "get_user_id", lambda: 1)
    flask_app.app.config["TESTING"] = True

    with flask_app.app.test_client() as c:
        c._db_path = db_path
        yield c


def seed(client, rows, user_id=1):
    """rows: list of (content, timestamp) tuples."""
    conn = sqlite3.connect(client._db_path)
    conn.executemany(
        "INSERT INTO ideas (content, timestamp, user_id) VALUES (?, ?, ?)",
        [(c, t, user_id) for c, t in rows],
    )
    conn.commit()
    conn.close()


def fts_rows(client):
    conn = sqlite3.connect(client._db_path)
    rows = conn.execute("SELECT rowid, content FROM ideas_fts ORDER BY rowid").fetchall()
    conn.close()
    return rows


# --- trigger sync -----------------------------------------------------------


def test_insert_trigger_indexes_new_idea(client):
    seed(client, [("espresso machine timer", "2026-03-04 10:00:00")])
    assert fts_rows(client) == [(1, "espresso machine timer")]


def test_update_trigger_reindexes_changed_content(client):
    seed(client, [("espresso machine timer", "2026-03-04 10:00:00")])
    conn = sqlite3.connect(client._db_path)
    conn.execute("UPDATE ideas SET content = 'kettle descaling' WHERE id = 1")
    conn.commit()
    conn.close()
    assert fts_rows(client) == [(1, "kettle descaling")]


def test_delete_trigger_removes_from_index(client):
    seed(client, [("espresso machine timer", "2026-03-04 10:00:00")])
    conn = sqlite3.connect(client._db_path)
    conn.execute("DELETE FROM ideas WHERE id = 1")
    conn.commit()
    conn.close()
    assert fts_rows(client) == []


def test_ensure_search_schema_is_idempotent(client):
    seed(client, [("espresso machine timer", "2026-03-04 10:00:00")])
    conn = sqlite3.connect(client._db_path)
    cur = conn.cursor()
    flask_app._ensure_search_schema(cur)
    flask_app._ensure_search_schema(cur)
    conn.commit()
    conn.close()
    assert fts_rows(client) == [(1, "espresso machine timer")]


def test_stale_text_embeddings_are_nulled(client):
    conn = sqlite3.connect(client._db_path)
    conn.execute(
        "INSERT INTO ideas (content, timestamp, embedding) VALUES (?, ?, ?)",
        ("old idea", "2026-03-04 10:00:00", "[0.1, 0.2, 0.3]"),
    )
    conn.commit()
    cur = conn.cursor()
    flask_app._ensure_search_schema(cur)
    conn.commit()
    remaining = conn.execute(
        "SELECT COUNT(*) FROM ideas WHERE embedding IS NOT NULL"
    ).fetchone()[0]
    conn.close()
    assert remaining == 0
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `python3 -m pytest test_search.py -v`
Expected: FAIL — `AttributeError: module 'app' has no attribute '_ensure_search_schema'`

- [ ] **Step 3: Implement `_ensure_search_schema`**

Add to `app.py` immediately after the ideas-column migration block (after `app.py:153`, before the categories migration at line 155):

```python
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
        # Populate from the existing 2461 rows. 'rebuild' is FTS5's canonical way to
        # regenerate an external-content index from its source table.
        cursor.execute("INSERT INTO ideas_fts(ideas_fts) VALUES('rebuild')")

    # Embeddings from the abandoned earlier run are JSON text of unknown model and
    # dimensionality. Mixing dimensionalities silently corrupts cosine results, so
    # discard them — backfill_embeddings.py regenerates everything locally.
    # Naturally idempotent: after this runs, no text-typed embeddings remain.
    cursor.execute("UPDATE ideas SET embedding = NULL WHERE typeof(embedding) = 'text'")
```

- [ ] **Step 4: Call it from `init_db`**

In `init_db`, immediately after the ideas-column migration block (after the `location_name` check at `app.py:153`), add:

```python
    _ensure_search_schema(cursor)
```

Note: `_ensure_search_schema` must be defined at module level *before* `init_db` runs. Place the function definition above `init_db`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `python3 -m pytest test_search.py -v`
Expected: 5 passed

- [ ] **Step 6: Commit**

```bash
git add app.py test_search.py
git commit -m "feat: FTS5 index over ideas.content with sync triggers"
```

---

### Task 2: `GET /ideas/search` full-text endpoint

**Files:**
- Modify: `app.py` (add `_fts_query` helper and the route; place immediately after `list_ideas`, which ends at `app.py:548`)
- Test: `test_search.py`

**Interfaces:**
- Consumes: `_ensure_search_schema` (Task 1), `get_conn()`, `get_user_id()`
- Produces: `GET /ideas/search?q=<str>&limit=<int>` → `{'ideas': [Idea], 'total': int}`. `Idea` is the exact shape `list_ideas` returns (id, content, timestamp, media_type, has_media, starred, owner_username, is_shared, category, media, latitude, longitude, location_name). Also produces `_fts_query(q: str) -> str`.

- [ ] **Step 1: Write the failing tests**

Append to `test_search.py`:

```python
# --- text search ------------------------------------------------------------


def ids_of(res):
    return [i["id"] for i in res.get_json()["ideas"]]


def test_search_finds_matching_idea(client):
    seed(client, [
        ("fix the espresso machine timer", "2026-03-04 10:00:00"),
        ("buy new running shoes", "2026-03-05 10:00:00"),
    ])
    res = client.get("/ideas/search?q=espresso")
    assert res.status_code == 200
    assert ids_of(res) == [1]


def test_search_matches_on_prefix_for_as_you_type(client):
    seed(client, [("fix the espresso machine timer", "2026-03-04 10:00:00")])
    res = client.get("/ideas/search?q=espres")
    assert ids_of(res) == [1]


def test_search_ranks_tighter_match_first(client):
    seed(client, [
        ("a long rambling note that eventually mentions espresso somewhere near "
         "the very end of a great many unrelated words about other subjects",
         "2026-03-04 10:00:00"),
        ("espresso", "2026-03-05 10:00:00"),
    ])
    res = client.get("/ideas/search?q=espresso")
    assert ids_of(res) == [2, 1]


def test_search_requires_all_words(client):
    seed(client, [
        ("espresso machine", "2026-03-04 10:00:00"),
        ("espresso tonic", "2026-03-05 10:00:00"),
    ])
    res = client.get("/ideas/search?q=espresso machine")
    assert ids_of(res) == [1]


def test_search_returns_full_idea_shape(client):
    seed(client, [("espresso machine timer", "2026-03-04 10:00:00")])
    idea = client.get("/ideas/search?q=espresso").get_json()["ideas"][0]
    for key in ("id", "content", "timestamp", "media_type", "has_media", "starred",
                "owner_username", "is_shared", "category", "media",
                "latitude", "longitude", "location_name"):
        assert key in idea, f"missing {key}"


def test_search_scopes_to_requesting_user(client):
    seed(client, [("espresso machine", "2026-03-04 10:00:00")], user_id=2)
    res = client.get("/ideas/search?q=espresso")
    assert ids_of(res) == []


def test_search_punctuation_only_query_returns_empty_not_error(client):
    seed(client, [("espresso machine", "2026-03-04 10:00:00")])
    res = client.get("/ideas/search?q=*()\"^")
    assert res.status_code == 200
    assert res.get_json()["ideas"] == []


def test_search_empty_query_returns_empty_not_error(client):
    seed(client, [("espresso machine", "2026-03-04 10:00:00")])
    res = client.get("/ideas/search?q=   ")
    assert res.status_code == 200
    assert res.get_json()["ideas"] == []


def test_search_reports_total(client):
    seed(client, [
        ("espresso one", "2026-03-04 10:00:00"),
        ("espresso two", "2026-03-05 10:00:00"),
    ])
    assert client.get("/ideas/search?q=espresso").get_json()["total"] == 2
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `python3 -m pytest test_search.py -k "search_" -v`
Expected: FAIL — 404 responses, since `/ideas/search` does not exist

- [ ] **Step 3: Implement the query sanitizer and route**

Add to `app.py` after `list_ideas` (after `app.py:548`):

```python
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

        conn = get_conn()
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()

        # bm25() returns more-negative scores for better matches, so plain ASC
        # ordering puts the tightest match first.
        cursor.execute('''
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
            WHERE ideas_fts MATCH ? AND i.user_id = ?
            ORDER BY bm25(ideas_fts)
            LIMIT ?
        ''', (match_expr, user_id, limit))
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

        ideas = []
        for row in ideas_rows:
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
                'media': media_by_idea.get(row['id'], []),
                'latitude': row['latitude'],
                'longitude': row['longitude'],
                'location_name': row['location_name'],
            }
            if row['category_id']:
                idea['category'] = {
                    'id': row['category_id'],
                    'name': row['category_name'],
                    'color': row['category_color']
                }
            ideas.append(idea)

        cursor.execute(
            'SELECT COUNT(*) FROM ideas_fts JOIN ideas i ON i.id = ideas_fts.rowid '
            'WHERE ideas_fts MATCH ? AND i.user_id = ?',
            (match_expr, user_id),
        )
        total = cursor.fetchone()[0]

        conn.close()
        return jsonify({'ideas': ideas, 'total': total}), 200
    except Exception as e:
        return jsonify({'error': str(e)}), 500
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `python3 -m pytest test_search.py -v`
Expected: 14 passed

- [ ] **Step 5: Commit**

```bash
git add app.py test_search.py
git commit -m "feat: GET /ideas/search full-text endpoint with bm25 ranking"
```

---

### Task 3: Ollama embedding client and BLOB storage

**Files:**
- Modify: `requirements.txt`
- Modify: `app.py` (add helpers next to `_ollama_chat` at `app.py:1648`)
- Test: `test_search.py`

**Interfaces:**
- Consumes: `OLLAMA_URL` env var
- Produces:
  - `_ollama_embed(texts: list[str]) -> list[list[float]]` — raises `RuntimeError` on any failure
  - `_pack_embedding(vec: list[float]) -> bytes` — L2-normalizes then packs float32
  - `_unpack_embeddings(blobs: list[bytes]) -> np.ndarray` — shape `(N, D)` float32

- [ ] **Step 1: Add numpy to requirements**

Append to `requirements.txt`:

```
numpy>=2.0.0
```

Install locally so tests run: `pip install 'numpy>=2.0.0'`

- [ ] **Step 2: Write the failing tests**

Append to `test_search.py`:

```python
# --- embedding storage ------------------------------------------------------


def test_pack_embedding_round_trips_through_blob(client):
    import numpy as np
    vec = [0.30, -0.40, 0.50, 0.70]
    blob = flask_app._pack_embedding(vec)
    out = flask_app._unpack_embeddings([blob])
    assert out.shape == (1, 4)
    assert out.dtype == np.float32
    # Stored normalized, so the vector is unit length and direction is preserved.
    assert np.isclose(np.linalg.norm(out[0]), 1.0, atol=1e-6)
    expected = np.array(vec, dtype=np.float32)
    expected = expected / np.linalg.norm(expected)
    assert np.allclose(out[0], expected, atol=1e-6)


def test_pack_embedding_handles_zero_vector_without_nan(client):
    import numpy as np
    out = flask_app._unpack_embeddings([flask_app._pack_embedding([0.0, 0.0, 0.0])])
    assert not np.isnan(out).any()


def test_unpack_stacks_multiple_blobs(client):
    blobs = [flask_app._pack_embedding([1.0, 0.0]), flask_app._pack_embedding([0.0, 1.0])]
    assert flask_app._unpack_embeddings(blobs).shape == (2, 2)


def test_ollama_embed_raises_runtime_error_when_unreachable(client, monkeypatch):
    monkeypatch.setenv("OLLAMA_URL", "http://127.0.0.1:1")
    with pytest.raises(RuntimeError):
        flask_app._ollama_embed(["hello"])
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `python3 -m pytest test_search.py -k "embedding or ollama_embed or unpack" -v`
Expected: FAIL — `AttributeError: module 'app' has no attribute '_pack_embedding'`

- [ ] **Step 4: Implement the helpers**

Add `import numpy as np` to the imports at the top of `app.py`. Then add these functions immediately after `_ollama_chat` (after `app.py:1673`):

```python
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
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `python3 -m pytest test_search.py -v`
Expected: 18 passed

- [ ] **Step 6: Commit**

```bash
git add app.py requirements.txt test_search.py
git commit -m "feat: local Ollama embedding client and float32 blob storage"
```

---

### Task 4: `POST /search` semantic endpoint

**Files:**
- Modify: `app.py` (replace the stub at `app.py:1435-1437`; add the matrix cache near the other module-level state)
- Test: `test_search.py`

**Interfaces:**
- Consumes: `_ollama_embed`, `_pack_embedding`, `_unpack_embeddings` (Task 3)
- Produces:
  - `POST /search` body `{'query': str, 'limit': int = 10, 'exclude_ids': list[int] = []}` → `{'results': [Idea + 'similarity': float]}`
  - `_invalidate_embedding_cache()` — call after any embedding write

- [ ] **Step 1: Write the failing tests**

Append to `test_search.py`:

```python
# --- semantic search --------------------------------------------------------


def store_embedding(client, idea_id, vec):
    conn = sqlite3.connect(client._db_path)
    conn.execute(
        "UPDATE ideas SET embedding = ? WHERE id = ?",
        (flask_app._pack_embedding(vec), idea_id),
    )
    conn.commit()
    conn.close()
    flask_app._invalidate_embedding_cache()


def post_search(client, **body):
    return client.post(
        "/search", data=json.dumps(body), content_type="application/json"
    )


def test_semantic_returns_nearest_idea(client, monkeypatch):
    seed(client, [
        ("mornings are rough", "2026-03-04 10:00:00"),
        ("tax paperwork due", "2026-03-05 10:00:00"),
    ])
    store_embedding(client, 1, [1.0, 0.0])
    store_embedding(client, 2, [0.0, 1.0])
    monkeypatch.setattr(flask_app, "_ollama_embed", lambda texts: [[1.0, 0.0]])

    results = post_search(client, query="waking up").get_json()["results"]
    assert [r["id"] for r in results] == [1]
    assert results[0]["similarity"] > 0.99


def test_semantic_drops_results_below_similarity_floor(client, monkeypatch):
    seed(client, [("unrelated thing", "2026-03-04 10:00:00")])
    store_embedding(client, 1, [0.0, 1.0])
    # Orthogonal to the query -> similarity 0.0, well under the 0.35 floor.
    monkeypatch.setattr(flask_app, "_ollama_embed", lambda texts: [[1.0, 0.0]])
    assert post_search(client, query="anything").get_json()["results"] == []


def test_semantic_honors_exclude_ids(client, monkeypatch):
    seed(client, [
        ("first", "2026-03-04 10:00:00"),
        ("second", "2026-03-05 10:00:00"),
    ])
    store_embedding(client, 1, [1.0, 0.0])
    store_embedding(client, 2, [0.98, 0.2])
    monkeypatch.setattr(flask_app, "_ollama_embed", lambda texts: [[1.0, 0.0]])

    results = post_search(client, query="x", exclude_ids=[1]).get_json()["results"]
    assert [r["id"] for r in results] == [2]


def test_semantic_returns_empty_when_ollama_unreachable(client, monkeypatch):
    seed(client, [("something", "2026-03-04 10:00:00")])
    store_embedding(client, 1, [1.0, 0.0])

    def boom(texts):
        raise RuntimeError("connection refused")

    monkeypatch.setattr(flask_app, "_ollama_embed", boom)
    res = post_search(client, query="anything")
    assert res.status_code == 200
    assert res.get_json()["results"] == []


def test_semantic_returns_empty_when_no_embeddings_exist(client, monkeypatch):
    seed(client, [("no vector yet", "2026-03-04 10:00:00")])
    monkeypatch.setattr(flask_app, "_ollama_embed", lambda texts: [[1.0, 0.0]])
    assert post_search(client, query="anything").get_json()["results"] == []


def test_semantic_scopes_to_requesting_user(client, monkeypatch):
    seed(client, [("other user idea", "2026-03-04 10:00:00")], user_id=2)
    store_embedding(client, 1, [1.0, 0.0])
    monkeypatch.setattr(flask_app, "_ollama_embed", lambda texts: [[1.0, 0.0]])
    assert post_search(client, query="anything").get_json()["results"] == []


def test_semantic_empty_query_returns_empty(client):
    assert post_search(client, query="  ").get_json()["results"] == []
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `python3 -m pytest test_search.py -k semantic -v`
Expected: FAIL — `AttributeError: module 'app' has no attribute '_invalidate_embedding_cache'`

- [ ] **Step 3: Implement the cache and endpoint**

Replace the stub at `app.py:1435-1437` entirely:

```python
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
    conn.close()

    by_id = {}
    for row in rows:
        item = {
            'id': row['id'],
            'content': row['content'],
            'timestamp': row['timestamp'],
            'media_type': row['media_type'] or 'text',
            'has_media': bool(row['has_media']),
            'starred': bool(row['starred']),
            'owner_username': row['owner_username'],
            'is_shared': bool(row['is_shared']),
            'category': None,
            'media': media_by_idea.get(row['id'], []),
            'latitude': row['latitude'],
            'longitude': row['longitude'],
            'location_name': row['location_name'],
            'similarity': score_by_id[row['id']],
        }
        if row['category_id']:
            item['category'] = {
                'id': row['category_id'],
                'name': row['category_name'],
                'color': row['category_color']
            }
        by_id[row['id']] = item

    # Preserve similarity ordering — the IN () query returns rows in rowid order.
    results = [by_id[i] for i in top_ids if i in by_id]
    return jsonify({'results': results}), 200
```

- [ ] **Step 4: Reset the embedding cache between tests**

`_embed_cache` is module state, so it survives from one test to the next and a
later test would read a matrix built from an earlier test's temp database. Add
this line to the `client` fixture in `test_search.py`, immediately after
`flask_app.app.config["TESTING"] = True`:

```python
    flask_app._invalidate_embedding_cache()
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `python3 -m pytest test_search.py -v`
Expected: 25 passed

- [ ] **Step 6: Commit**

```bash
git add app.py test_search.py
git commit -m "feat: local semantic search replacing the stubbed /search endpoint"
```

---

### Task 5: Embed on write, and the backfill script

**Files:**
- Modify: `app.py` (add `_embed_idea_async`; call it from `create_idea` at `app.py:961`, the PATCH route at `app.py:1314`, and `transcribe_audio` at `app.py:1521`)
- Create: `backfill_embeddings.py`
- Test: `test_search.py`

**Interfaces:**
- Consumes: `_ollama_embed`, `_pack_embedding`, `_invalidate_embedding_cache` (Tasks 3–4)
- Produces: `_embed_idea_async(idea_id: int, content: str)` — intended to run in a daemon thread; never raises

- [ ] **Step 1: Write the failing tests**

Append to `test_search.py`:

```python
# --- embed on write ---------------------------------------------------------


def test_embed_idea_async_stores_a_blob(client, monkeypatch):
    seed(client, [("a thought", "2026-03-04 10:00:00")])
    monkeypatch.setattr(flask_app, "_ollama_embed", lambda texts: [[1.0, 0.0]])
    flask_app._embed_idea_async(1, "a thought")

    conn = sqlite3.connect(client._db_path)
    blob = conn.execute("SELECT embedding FROM ideas WHERE id = 1").fetchone()[0]
    conn.close()
    assert isinstance(blob, bytes)
    assert len(blob) == 8  # 2 float32 values


def test_embed_idea_async_swallows_ollama_failure(client, monkeypatch):
    seed(client, [("a thought", "2026-03-04 10:00:00")])

    def boom(texts):
        raise RuntimeError("connection refused")

    monkeypatch.setattr(flask_app, "_ollama_embed", boom)
    flask_app._embed_idea_async(1, "a thought")  # must not raise

    conn = sqlite3.connect(client._db_path)
    blob = conn.execute("SELECT embedding FROM ideas WHERE id = 1").fetchone()[0]
    conn.close()
    assert blob is None


def test_embed_idea_async_skips_blank_content(client, monkeypatch):
    seed(client, [("", "2026-03-04 10:00:00")])
    called = []
    monkeypatch.setattr(
        flask_app, "_ollama_embed", lambda texts: called.append(texts) or [[1.0]]
    )
    flask_app._embed_idea_async(1, "   ")
    assert called == []
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `python3 -m pytest test_search.py -k embed_idea -v`
Expected: FAIL — `AttributeError: module 'app' has no attribute '_embed_idea_async'`

- [ ] **Step 3: Implement `_embed_idea_async`**

Add to `app.py` immediately after `_unpack_embeddings` (Task 3):

```python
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
        cursor.execute(
            'UPDATE ideas SET embedding = ? WHERE id = ?',
            (_pack_embedding(vector), idea_id),
        )
        conn.commit()
        conn.close()
        _invalidate_embedding_cache()
    except Exception as e:
        app.logger.warning(f'Embedding idea {idea_id} failed: {e}')
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `python3 -m pytest test_search.py -v`
Expected: 28 passed

- [ ] **Step 5: Wire it into the three write paths**

In `create_idea`, immediately after the reverse-geocode thread block (after `app.py:1006`), add:

```python
        # Fire-and-forget embedding so the idea becomes semantically findable.
        # Never blocks the capture response.
        threading.Thread(
            target=_embed_idea_async,
            args=(idea_id, content),
            daemon=True,
        ).start()
```

In `update_idea` (`app.py:1314`), replace the tail of the `try` block — currently `conn.commit()` / `conn.close()` / `return jsonify({'message': 'Idea updated.'}), 200` at `app.py:1344-1346` — with:

```python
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
```

In `transcribe_audio` at `app.py:1521`, immediately before the `return jsonify({'id': idea_id, 'content': new_content, ...})` at `app.py:1580`, add:

```python
    threading.Thread(
        target=_embed_idea_async,
        args=(idea_id, new_content),
        daemon=True,
    ).start()
```

- [ ] **Step 6: Verify the full suite still passes**

Run: `python3 -m pytest test_search.py test_ideas_date_range.py -v`
Expected: all pass

- [ ] **Step 7: Write the backfill script**

Create `backfill_embeddings.py`:

```python
#!/usr/bin/env python3
"""Generate embeddings for every idea that lacks one.

Run once after deploying the search rework, then only if embeddings are ever
reset. Idempotent and resumable — re-running processes only rows still NULL.

    docker exec think_tank_api python backfill_embeddings.py

Expected runtime: a few minutes for ~2500 ideas on CPU.
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import app as flask_app

BATCH_SIZE = 32


def main():
    conn = flask_app.get_conn()
    cursor = conn.cursor()

    cursor.execute(
        "SELECT COUNT(*) FROM ideas "
        "WHERE embedding IS NULL AND content IS NOT NULL AND TRIM(content) != ''"
    )
    remaining = cursor.fetchone()[0]
    if remaining == 0:
        print("Nothing to do — every idea already has an embedding.")
        conn.close()
        return 0

    print(f"Embedding {remaining} ideas in batches of {BATCH_SIZE}...")

    # Fail fast with a readable message rather than a stack trace per batch.
    # The ollama service sits behind `profiles: [ollama]` and may simply be down.
    try:
        flask_app._ollama_embed(["warmup"])
    except RuntimeError as e:
        print(f"ERROR: cannot reach the Ollama embedding service.\n  {e}", file=sys.stderr)
        print(
            "\nCheck that the container is running and the model is pulled:\n"
            "  docker compose --profile ollama up -d ollama\n"
            "  docker exec think_tank_ollama ollama pull nomic-embed-text",
            file=sys.stderr,
        )
        conn.close()
        return 1

    done = 0
    while True:
        cursor.execute(
            "SELECT id, content FROM ideas "
            "WHERE embedding IS NULL AND content IS NOT NULL AND TRIM(content) != '' "
            "ORDER BY id LIMIT ?",
            (BATCH_SIZE,),
        )
        rows = cursor.fetchall()
        if not rows:
            break

        ids = [r['id'] for r in rows]
        texts = [r['content'] for r in rows]
        try:
            vectors = flask_app._ollama_embed(texts)
        except RuntimeError as e:
            print(f"\nERROR on batch starting at id {ids[0]}: {e}", file=sys.stderr)
            print("Re-run to resume — completed rows are already saved.", file=sys.stderr)
            conn.commit()
            conn.close()
            return 1

        for idea_id, vector in zip(ids, vectors):
            cursor.execute(
                "UPDATE ideas SET embedding = ? WHERE id = ?",
                (flask_app._pack_embedding(vector), idea_id),
            )
        conn.commit()

        done += len(rows)
        print(f"  {done}/{remaining}", flush=True)

    conn.close()
    flask_app._invalidate_embedding_cache()
    print(f"Done — {done} ideas embedded.")
    return 0


if __name__ == '__main__':
    sys.exit(main())
```

- [ ] **Step 8: Commit**

```bash
git add app.py backfill_embeddings.py test_search.py
git commit -m "feat: embed ideas on write and add resumable backfill script"
```

---

### Task 6: Frontend data layer — `api.ts`, types, and `use-search.ts`

**Files:**
- Modify: `frontend/lib/api.ts:112-119`
- Modify: `frontend/lib/types.ts:60-66`
- Rewrite: `frontend/lib/hooks/use-search.ts`
- Modify: `frontend/package.json` (remove `fuse.js`)

**Interfaces:**
- Consumes: `GET /ideas/search` (Task 2), `POST /search` (Task 4)
- Produces: `useSearch()` returning `{ query, setQuery, matches, related, isSearching, isLoadingRelated, clear }` where `matches: Idea[]`, `related: SearchResult[]`

- [ ] **Step 1: Update the `SearchResult` type**

Replace `frontend/lib/types.ts:60-66` with:

```ts
// Semantic results carry the full idea shape so IdeaCard renders them
// identically to feed and text-search results.
export interface SearchResult extends Idea {
  similarity: number;
}
```

- [ ] **Step 2: Update `api.ts`**

Replace `frontend/lib/api.ts:112-119` with:

```ts
export async function searchIdeasText(query: string, limit = 50) {
  const res = await fetch(
    `${API_BASE}/ideas/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return handleResponse<{ ideas: import("./types").Idea[]; total: number }>(res);
}

export async function searchIdeas(query: string, excludeIds: number[] = [], limit = 10) {
  const res = await fetch(`${API_BASE}/search`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, exclude_ids: excludeIds, limit }),
  });
  return handleResponse<{ results: import("./types").SearchResult[] }>(res);
}
```

- [ ] **Step 3: Rewrite `use-search.ts`**

Replace the entire contents of `frontend/lib/hooks/use-search.ts`:

```ts
import { useState, useEffect, useRef, useCallback } from "react";
import { searchIdeasText, searchIdeas } from "@/lib/api";
import type { Idea, SearchResult } from "@/lib/types";

// Text results land fast enough to feel instant while typing; the semantic call
// costs an Ollama round trip, so it waits for a real pause. The two run
// independently — semantic latency never delays the matches above it.
const TEXT_DEBOUNCE_MS = 150;
const SEMANTIC_DEBOUNCE_MS = 400;

export function useSearch() {
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Idea[]>([]);
  const [related, setRelated] = useState<SearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [isLoadingRelated, setIsLoadingRelated] = useState(false);

  // Monotonic request counter. Responses that resolve out of order are dropped
  // rather than overwriting results from a newer keystroke.
  const textSeq = useRef(0);
  const semanticSeq = useRef(0);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setMatches([]);
      setRelated([]);
      setIsSearching(false);
      setIsLoadingRelated(false);
      return;
    }

    setIsSearching(true);
    const seq = ++textSeq.current;
    const timer = setTimeout(async () => {
      try {
        const { ideas } = await searchIdeasText(q);
        if (seq === textSeq.current) setMatches(ideas);
      } catch {
        if (seq === textSeq.current) setMatches([]);
      } finally {
        if (seq === textSeq.current) setIsSearching(false);
      }
    }, TEXT_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    const q = query.trim();
    if (!q) return;

    setIsLoadingRelated(true);
    const seq = ++semanticSeq.current;
    const timer = setTimeout(async () => {
      try {
        // Exclude what text search already surfaced so the two sections never
        // show the same idea twice.
        const excludeIds = matches.map((m) => m.id);
        const { results } = await searchIdeas(q, excludeIds);
        if (seq === semanticSeq.current) setRelated(results);
      } catch {
        if (seq === semanticSeq.current) setRelated([]);
      } finally {
        if (seq === semanticSeq.current) setIsLoadingRelated(false);
      }
    }, SEMANTIC_DEBOUNCE_MS);

    return () => clearTimeout(timer);
    // `matches` is intentionally omitted: including it would re-fire the
    // semantic request every time text results land, doubling Ollama calls per
    // keystroke. The exclude list is read at call time, which is close enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const clear = useCallback(() => setQuery(""), []);

  return { query, setQuery, matches, related, isSearching, isLoadingRelated, clear };
}
```

- [ ] **Step 4: Remove the Fuse.js dependency**

```bash
cd frontend && npm uninstall fuse.js
```

Then confirm nothing else imports it:

```bash
grep -rn "fuse" frontend/app frontend/components frontend/lib --include=*.ts --include=*.tsx -i
```

Expected: no output. If anything remains, remove those usages before continuing.

- [ ] **Step 5: Typecheck**

Run: `cd frontend && npx tsc --noEmit`
Expected: errors only in `search-bar.tsx`, `search-results.tsx`, and `home-client.tsx` — those are fixed in Task 7. No errors in `use-search.ts`, `api.ts`, or `types.ts`.

- [ ] **Step 6: Commit**

```bash
git add frontend/lib frontend/package.json frontend/package-lock.json
git commit -m "feat: server-backed search hook, drop Fuse.js client index"
```

---

### Task 7: Frontend UI — search bar and two-section results

**Files:**
- Rewrite: `frontend/components/search/search-bar.tsx`
- Rewrite: `frontend/components/search/search-results.tsx`
- Modify: `frontend/components/ideas/idea-card.tsx:24-48` (add optional `highlight` prop)
- Modify: `frontend/components/home-client.tsx:170-185`

**Interfaces:**
- Consumes: `useSearch()` (Task 6)
- Produces: final UI. No further tasks depend on it.

- [ ] **Step 1: Rewrite `search-bar.tsx`**

```tsx
"use client";

import { Search, X } from "lucide-react";

interface SearchBarProps {
  query: string;
  onQueryChange: (q: string) => void;
  onClear: () => void;
}

export function SearchBar({ query, onQueryChange, onClear }: SearchBarProps) {
  return (
    <div className="relative mb-4">
      <div
        className="flex items-center gap-2 rounded-lg px-3 py-2.5"
        style={{
          backgroundColor: "var(--card)",
          border: "1px solid var(--border)",
        }}
      >
        <Search size={16} style={{ color: "var(--muted-foreground)" }} />
        <input
          type="text"
          placeholder="Search ideas..."
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          className="flex-1 bg-transparent outline-none text-sm"
          style={{ color: "var(--foreground)" }}
        />
        {query.length > 0 && (
          <button
            onClick={onClear}
            aria-label="Clear search"
            className="p-1 -mr-1 rounded-md"
            style={{ color: "var(--muted-foreground)" }}
          >
            <X size={16} />
          </button>
        )}
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Add matched-term highlighting to `IdeaCard`**

`linkify` (`frontend/components/ideas/idea-card.tsx:24-48`) pushes plain strings
for every non-URL segment, so highlighting is a post-pass over those strings —
URLs are left alone.

Replace `linkify` with:

```tsx
function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Wrap occurrences of any search term in a <mark>. Applied only to the plain-text
// segments linkify produces, so anchors are never split mid-href.
function highlightText(text: string, terms: string[], keyPrefix: string) {
  if (terms.length === 0) return [text];
  const pattern = new RegExp(`(${terms.map(escapeRegExp).join("|")})`, "gi");
  return text.split(pattern).map((chunk, i) =>
    pattern.test(chunk) && i % 2 === 1 ? (
      <mark
        key={`${keyPrefix}-${i}`}
        style={{
          backgroundColor: "var(--primary, #6366f1)33",
          color: "inherit",
          borderRadius: "2px",
        }}
      >
        {chunk}
      </mark>
    ) : (
      chunk
    )
  );
}

function linkify(text: string, terms: string[] = []) {
  const parts: React.ReactNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  URL_REGEX.lastIndex = 0;
  while ((match = URL_REGEX.exec(text)) !== null) {
    if (match.index > last) {
      parts.push(...highlightText(text.slice(last, match.index), terms, `h${last}`));
    }
    parts.push(
      <a
        key={match.index}
        href={match[0]}
        target="_blank"
        rel="noopener noreferrer"
        className="underline"
        style={{ color: "var(--primary, #6366f1)" }}
        onClick={(e) => e.stopPropagation()}
      >
        {match[0]}
      </a>
    );
    last = match.index + match[0].length;
  }
  if (last < text.length) {
    parts.push(...highlightText(text.slice(last), terms, `h${last}`));
  }
  return parts;
}
```

Add `highlight` to the component's props interface as `highlight?: string[]`,
accept it in the destructured params with a default of `EMPTY_HIGHLIGHT`, and
change line 90 to:

```tsx
  const linkedContent = useMemo(
    () => linkify(idea.content, highlight),
    [idea.content, highlight]
  );
```

Declare the default outside the component so the `useMemo` dependency is
referentially stable across renders:

```tsx
const EMPTY_HIGHLIGHT: string[] = [];
```

- [ ] **Step 3: Rewrite `search-results.tsx`**

```tsx
"use client";

import { useMemo } from "react";
import type { Idea, SearchResult } from "@/lib/types";
import { IdeaCard } from "@/components/ideas/idea-card";
import { Skeleton } from "@/components/ui/skeleton";

interface SearchResultsProps {
  query: string;
  matches: Idea[];
  related: SearchResult[];
  isSearching: boolean;
  isLoadingRelated: boolean;
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <p
      className="text-[11px] uppercase tracking-wider mb-2"
      style={{ color: "var(--muted-foreground)" }}
    >
      {children}
    </p>
  );
}

export function SearchResults({
  query,
  matches,
  related,
  isSearching,
  isLoadingRelated,
}: SearchResultsProps) {
  // Mirrors the backend's _fts_query tokenizer so what gets highlighted is what
  // actually got searched.
  const terms = useMemo(
    () =>
      query
        .split(/\s+/)
        .map((t) => t.replace(/[^\p{L}\p{N}_]/gu, ""))
        .filter(Boolean),
    [query]
  );

  if (!query.trim()) {
    return (
      <div className="text-center py-20" style={{ color: "var(--muted-foreground)" }}>
        Search your ideas
      </div>
    );
  }

  if (isSearching && matches.length === 0) {
    return (
      <div className="space-y-3">
        {Array.from({ length: 5 }).map((_, i) => (
          <Skeleton key={i} className="h-20 w-full rounded-xl" />
        ))}
      </div>
    );
  }

  const nothingAnywhere =
    matches.length === 0 && related.length === 0 && !isLoadingRelated;

  if (nothingAnywhere) {
    return (
      <div className="text-center py-20" style={{ color: "var(--muted-foreground)" }}>
        No ideas found.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {matches.length > 0 && (
        <div className="space-y-2">
          <SectionLabel>Matches · {matches.length}</SectionLabel>
          {matches.map((idea) => (
            <IdeaCard key={idea.id} idea={idea} highlight={terms} />
          ))}
        </div>
      )}

      {/* Rendered in its own section so semantic latency never shifts the
          matches above it. */}
      {(isLoadingRelated || related.length > 0) && (
        <div className="space-y-2">
          <SectionLabel>Related · by meaning</SectionLabel>
          {isLoadingRelated && related.length === 0 ? (
            <Skeleton className="h-20 w-full rounded-xl" />
          ) : (
            related.map((idea) => <IdeaCard key={idea.id} idea={idea} />)
          )}
        </div>
      )}
    </div>
  );
}
```

- [ ] **Step 4: Rewire `home-client.tsx`**

Change line 86 from `const search = useSearch(ideas);` to:

```tsx
  const search = useSearch();
```

Replace the search-tab block at lines 170-185 with:

```tsx
        {activeTab === "search" && (
          <>
            <SearchBar
              query={search.query}
              onQueryChange={search.setQuery}
              onClear={search.clear}
            />
            <SearchResults
              query={search.query}
              matches={search.matches}
              related={search.related}
              isSearching={search.isSearching}
              isLoadingRelated={search.isLoadingRelated}
            />
          </>
        )}
```

- [ ] **Step 5: Typecheck and lint**

Run: `cd frontend && npx tsc --noEmit && npm run lint`
Expected: no errors

- [ ] **Step 6: Commit**

```bash
git add frontend/components
git commit -m "feat: single-field search UI with matches and related sections"
```

---

### Task 8: Deploy and verify against real data

**Files:** none — operational task.

**Interfaces:**
- Consumes: everything from Tasks 1–7

- [ ] **Step 1: Back up the database**

```bash
cd /home/ardi/Projects/think_tank
cp notes.db "notes.db.bak-$(date +%Y%m%d-%H%M%S)"
ls -la notes.db.bak-*
```

This migration nulls the 549 stale embeddings, so take the backup before the new Flask image starts.

- [ ] **Step 2: Pull the embedding model**

```bash
docker compose --profile ollama up -d ollama
docker exec think_tank_ollama ollama pull nomic-embed-text
docker exec think_tank_ollama ollama list
```

Expected: `nomic-embed-text` appears in the list (~274 MB).

- [ ] **Step 3: Rebuild and restart both services**

```bash
docker compose build --no-cache flask && docker compose up -d --force-recreate flask
docker compose build --no-cache nextjs && docker compose up -d --force-recreate nextjs
docker logs think_tank_api --tail=30
```

Expected: no errors on startup. The FTS index builds during `init_db`.

- [ ] **Step 4: Verify the index populated**

```bash
docker exec think_tank_api python3 -c "
import sqlite3
c = sqlite3.connect('notes.db')
print('ideas:', c.execute('SELECT COUNT(*) FROM ideas').fetchone()[0])
print('fts:  ', c.execute('SELECT COUNT(*) FROM ideas_fts').fetchone()[0])
print('stale embeddings:', c.execute(\"SELECT COUNT(*) FROM ideas WHERE typeof(embedding)='text'\").fetchone()[0])
"
```

Expected: `fts` matches `ideas` (~2461), `stale embeddings` is 0.

- [ ] **Step 5: Verify text search against real data**

```bash
curl -s "http://localhost:6000/ideas/search?q=idea&limit=3" | python3 -m json.tool | head -30
```

Expected: a `total` above zero and up to 3 populated idea objects. If this returns `Unauthorized`, pass whatever user header the other direct-port calls use — check how `/ideas` is called from `send_daily_email.py`.

- [ ] **Step 6: Run the backfill**

```bash
docker exec think_tank_api python backfill_embeddings.py
```

Expected: progress lines counting to ~2461, ending in `Done`. Takes a few minutes on CPU.

- [ ] **Step 7: Verify semantic search returns real results**

```bash
curl -s -X POST http://localhost:6000/search \
  -H 'Content-Type: application/json' \
  -d '{"query":"things that make mornings easier","limit":3}' \
  | python3 -m json.tool | head -30
```

Expected: up to 3 results with `similarity` values above 0.35.

- [ ] **Step 8: Verify in the PWA**

Open http://localhost:3004, go to the search tab, and confirm:
- typing shows matches within a keystroke or two
- a partial word (`espres`) matches
- matched words are highlighted in the `Matches` section, and links inside a
  highlighted idea are still tappable
- a `Related · by meaning` section appears shortly after you stop typing
- the ✕ clears the field and empties both sections
- tapping any result opens its detail page

- [ ] **Step 9: Run the full test suite**

```bash
cd /home/ardi/Projects/think_tank && python3 -m pytest test_search.py test_ideas_date_range.py -v
```

Expected: all pass

- [ ] **Step 10: Commit any fixes and clean up the backup**

Only after everything above passes:

```bash
rm notes.db.bak-*
```

---

## Rollback

If the migration misbehaves:

```bash
docker compose stop flask
cp notes.db.bak-<timestamp> notes.db
git revert <commit-range>
docker compose build --no-cache flask && docker compose up -d --force-recreate flask
```

Dropping just the FTS index without a full restore:

```sql
DROP TRIGGER IF EXISTS ideas_fts_ins;
DROP TRIGGER IF EXISTS ideas_fts_del;
DROP TRIGGER IF EXISTS ideas_fts_upd;
DROP TABLE IF EXISTS ideas_fts;
```
