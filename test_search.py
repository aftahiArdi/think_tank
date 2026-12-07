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
            in_thread INTEGER NOT NULL DEFAULT 0,
            client_id TEXT,
            parent_id INTEGER,
            prompt TEXT,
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
        flask_app._links.register(c)  # as get_conn does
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
