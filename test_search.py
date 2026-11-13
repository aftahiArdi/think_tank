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
            client_id TEXT,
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
    # Every idea-returning endpoint now joins tags via _serialize_idea, so the
    # tables have to exist even for tests that never use them.
    flask_app._ensure_tags_schema(cur)
    conn.commit()
    conn.close()

    def make_conn():
        c = sqlite3.connect(db_path)
        c.row_factory = sqlite3.Row
        return c

    monkeypatch.setattr(flask_app, "get_conn", make_conn)
    monkeypatch.setattr(flask_app, "get_user_id", lambda: 1)
    flask_app.app.config["TESTING"] = True
    flask_app._invalidate_embedding_cache()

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
