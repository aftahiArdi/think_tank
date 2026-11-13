"""Tests for tags: schema, CRUD, assignment, and tag-filtered reads.

The fixture builds a minimal schema by hand rather than calling init_db(), so
tests never touch the real notes.db. PRAGMA foreign_keys=ON is set on every
test connection — without it SQLite silently skips ON DELETE CASCADE, and the
cascade tests would pass for the wrong reason.
"""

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
    conn.execute("PRAGMA foreign_keys=ON")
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
    conn.execute("INSERT INTO users (id, username) VALUES (2, 'other')")

    cur = conn.cursor()
    flask_app._ensure_search_schema(cur)
    flask_app._ensure_tags_schema(cur)
    conn.commit()
    conn.close()

    def make_conn():
        c = sqlite3.connect(db_path)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA foreign_keys=ON")
        return c

    monkeypatch.setattr(flask_app, "get_conn", make_conn)
    monkeypatch.setattr(flask_app, "get_user_id", lambda: 1)
    flask_app.app.config["TESTING"] = True
    flask_app._invalidate_embedding_cache()

    with flask_app.app.test_client() as c:
        c._db_path = db_path
        yield c


def seed_ideas(client, rows, user_id=1):
    """rows: list of (content, timestamp) tuples. Returns the inserted ids."""
    conn = sqlite3.connect(client._db_path)
    cur = conn.cursor()
    ids = []
    for content, ts in rows:
        cur.execute(
            "INSERT INTO ideas (content, timestamp, user_id) VALUES (?, ?, ?)",
            (content, ts, user_id),
        )
        ids.append(cur.lastrowid)
    conn.commit()
    conn.close()
    return ids


def seed_tag(client, name, color="#71717a", sort_order=0, user_id=1):
    conn = sqlite3.connect(client._db_path)
    cur = conn.cursor()
    cur.execute(
        "INSERT INTO tags (name, color, sort_order, user_id) VALUES (?, ?, ?, ?)",
        (name, color, sort_order, user_id),
    )
    tag_id = cur.lastrowid
    conn.commit()
    conn.close()
    return tag_id


def assign(client, idea_id, tag_ids):
    conn = sqlite3.connect(client._db_path)
    conn.executemany(
        "INSERT OR IGNORE INTO idea_tags (idea_id, tag_id) VALUES (?, ?)",
        [(idea_id, t) for t in tag_ids],
    )
    conn.commit()
    conn.close()


def query(client, sql, params=()):
    conn = sqlite3.connect(client._db_path)
    rows = conn.execute(sql, params).fetchall()
    conn.close()
    return rows


# --- schema -----------------------------------------------------------------


def test_ensure_tags_schema_is_idempotent(client):
    conn = sqlite3.connect(client._db_path)
    cur = conn.cursor()
    flask_app._ensure_tags_schema(cur)
    flask_app._ensure_tags_schema(cur)
    conn.commit()
    conn.close()
    tables = {r[0] for r in query(client, "SELECT name FROM sqlite_master WHERE type='table'")}
    assert {"tags", "idea_tags"} <= tables


def test_duplicate_tag_name_for_same_user_is_rejected_by_schema(client):
    seed_tag(client, "important")
    with pytest.raises(sqlite3.IntegrityError):
        seed_tag(client, "important")


def test_same_tag_name_under_different_user_is_allowed(client):
    seed_tag(client, "important", user_id=1)
    seed_tag(client, "important", user_id=2)
    assert len(query(client, "SELECT id FROM tags WHERE name = 'important'")) == 2


def test_deleting_tag_cascades_to_assignments_and_keeps_ideas(client):
    idea_id = seed_ideas(client, [("espresso timer", "2026-03-04 10:00:00")])[0]
    tag_id = seed_tag(client, "important")
    assign(client, idea_id, [tag_id])

    conn = sqlite3.connect(client._db_path)
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("DELETE FROM tags WHERE id = ?", (tag_id,))
    conn.commit()
    conn.close()

    assert query(client, "SELECT idea_id FROM idea_tags") == []
    assert len(query(client, "SELECT id FROM ideas WHERE id = ?", (idea_id,))) == 1


def test_deleting_idea_cascades_to_assignments(client):
    idea_id = seed_ideas(client, [("espresso timer", "2026-03-04 10:00:00")])[0]
    tag_id = seed_tag(client, "important")
    assign(client, idea_id, [tag_id])

    conn = sqlite3.connect(client._db_path)
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("DELETE FROM ideas WHERE id = ?", (idea_id,))
    conn.commit()
    conn.close()

    assert query(client, "SELECT idea_id FROM idea_tags") == []
    assert len(query(client, "SELECT id FROM tags WHERE id = ?", (tag_id,))) == 1


def test_repeated_assignment_is_a_noop(client):
    idea_id = seed_ideas(client, [("espresso timer", "2026-03-04 10:00:00")])[0]
    tag_id = seed_tag(client, "important")
    assign(client, idea_id, [tag_id])
    assign(client, idea_id, [tag_id])
    assert len(query(client, "SELECT idea_id FROM idea_tags")) == 1


# --- helpers ----------------------------------------------------------------


def test_tags_for_ideas_groups_by_idea_in_sort_order(client):
    a, b = seed_ideas(
        client,
        [("first", "2026-03-04 10:00:00"), ("second", "2026-03-04 11:00:00")],
    )
    later = seed_tag(client, "music", color="#a78bfa", sort_order=5)
    earlier = seed_tag(client, "important", color="#f472b6", sort_order=1)
    assign(client, a, [later, earlier])

    conn = sqlite3.connect(client._db_path)
    conn.row_factory = sqlite3.Row
    result = flask_app._tags_for_ideas(conn.cursor(), [a, b])
    conn.close()

    assert [t["name"] for t in result[a]] == ["important", "music"]
    assert result[a][0] == {"id": earlier, "name": "important", "color": "#f472b6"}
    assert b not in result


def test_tags_for_ideas_with_empty_list_returns_empty_dict(client):
    conn = sqlite3.connect(client._db_path)
    conn.row_factory = sqlite3.Row
    assert flask_app._tags_for_ideas(conn.cursor(), []) == {}
    conn.close()


def test_serialize_idea_defaults_tags_to_empty_list(client):
    seed_ideas(client, [("espresso timer", "2026-03-04 10:00:00")])
    conn = sqlite3.connect(client._db_path)
    conn.row_factory = sqlite3.Row
    row = conn.execute(
        """SELECT i.id, i.content, i.timestamp, i.media_type, i.has_media, i.starred,
                  i.category_id, i.latitude, i.longitude, i.location_name,
                  NULL as category_name, NULL as category_color,
                  u.username as owner_username, 0 as is_shared
           FROM ideas i LEFT JOIN users u ON i.user_id = u.id WHERE i.id = 1"""
    ).fetchone()
    conn.close()

    idea = flask_app._serialize_idea(row, [], [])
    assert idea["tags"] == []
    assert idea["category"] is None
    assert idea["id"] == 1
    assert idea["media"] == []
    assert idea["media_type"] == "text"


# --- serializer rollout -----------------------------------------------------


def test_list_ideas_includes_tags(client):
    idea_id = seed_ideas(client, [("espresso timer", "2026-03-04 10:00:00")])[0]
    tag_id = seed_tag(client, "important", color="#f472b6")
    assign(client, idea_id, [tag_id])

    body = client.get("/ideas").get_json()
    assert body["ideas"][0]["tags"] == [
        {"id": tag_id, "name": "important", "color": "#f472b6"}
    ]


def test_list_ideas_untagged_has_empty_tags(client):
    seed_ideas(client, [("espresso timer", "2026-03-04 10:00:00")])
    body = client.get("/ideas").get_json()
    assert body["ideas"][0]["tags"] == []


def test_get_single_idea_includes_tags(client):
    idea_id = seed_ideas(client, [("espresso timer", "2026-03-04 10:00:00")])[0]
    tag_id = seed_tag(client, "important")
    assign(client, idea_id, [tag_id])

    body = client.get(f"/ideas/{idea_id}").get_json()
    assert [t["name"] for t in body["tags"]] == ["important"]


def test_text_search_includes_tags(client):
    idea_id = seed_ideas(client, [("espresso timer", "2026-03-04 10:00:00")])[0]
    tag_id = seed_tag(client, "important")
    assign(client, idea_id, [tag_id])

    body = client.get("/ideas/search?q=espresso").get_json()
    assert [t["name"] for t in body["ideas"][0]["tags"]] == ["important"]


# --- tag CRUD ---------------------------------------------------------------


def test_list_tags_reports_idea_counts(client):
    a, b = seed_ideas(
        client, [("one", "2026-03-04 10:00:00"), ("two", "2026-03-04 11:00:00")]
    )
    important = seed_tag(client, "important", sort_order=0)
    music = seed_tag(client, "music", sort_order=1)
    assign(client, a, [important])
    assign(client, b, [important])

    body = client.get("/tags").get_json()
    by_name = {t["name"]: t for t in body["tags"]}
    assert by_name["important"]["idea_count"] == 2
    assert by_name["music"]["idea_count"] == 0
    assert [t["name"] for t in body["tags"]] == ["important", "music"]
    assert by_name["music"]["id"] == music


def test_list_tags_excludes_other_users_tags(client):
    seed_tag(client, "mine", user_id=1)
    seed_tag(client, "theirs", user_id=2)
    body = client.get("/tags").get_json()
    assert [t["name"] for t in body["tags"]] == ["mine"]


def test_create_tag(client):
    res = client.post("/tags", json={"name": "important", "color": "#f472b6"})
    assert res.status_code == 201
    body = res.get_json()
    assert body["name"] == "important"
    assert body["color"] == "#f472b6"
    assert body["idea_count"] == 0


def test_create_tag_trims_whitespace(client):
    client.post("/tags", json={"name": "  important  "})
    assert [r[0] for r in query(client, "SELECT name FROM tags")] == ["important"]


def test_create_tag_rejects_empty_name(client):
    res = client.post("/tags", json={"name": "   "})
    assert res.status_code == 400
    assert query(client, "SELECT id FROM tags") == []


def test_create_duplicate_tag_returns_409(client):
    client.post("/tags", json={"name": "important"})
    res = client.post("/tags", json={"name": "important"})
    assert res.status_code == 409
    assert len(query(client, "SELECT id FROM tags")) == 1


def test_create_tag_appends_to_end_of_sort_order(client):
    seed_tag(client, "first", sort_order=3)
    res = client.post("/tags", json={"name": "second"})
    assert res.get_json()["sort_order"] == 4


def test_rename_tag(client):
    tag_id = seed_tag(client, "important")
    res = client.patch(f"/tags/{tag_id}", json={"name": "urgent"})
    assert res.status_code == 200
    assert query(client, "SELECT name FROM tags WHERE id = ?", (tag_id,))[0][0] == "urgent"


def test_rename_to_existing_name_returns_409(client):
    seed_tag(client, "important")
    other = seed_tag(client, "music", sort_order=1)
    res = client.patch(f"/tags/{other}", json={"name": "important"})
    assert res.status_code == 409
    assert query(client, "SELECT name FROM tags WHERE id = ?", (other,))[0][0] == "music"


def test_patch_tag_updates_color_and_sort_order(client):
    tag_id = seed_tag(client, "important")
    client.patch(f"/tags/{tag_id}", json={"color": "#34d399", "sort_order": 9})
    row = query(client, "SELECT color, sort_order FROM tags WHERE id = ?", (tag_id,))[0]
    assert row == ("#34d399", 9)


def test_patch_other_users_tag_returns_404(client):
    tag_id = seed_tag(client, "theirs", user_id=2)
    res = client.patch(f"/tags/{tag_id}", json={"name": "mine"})
    assert res.status_code == 404


def test_delete_tag_removes_assignments_not_ideas(client):
    idea_id = seed_ideas(client, [("espresso timer", "2026-03-04 10:00:00")])[0]
    tag_id = seed_tag(client, "important")
    assign(client, idea_id, [tag_id])

    res = client.delete(f"/tags/{tag_id}")
    assert res.status_code == 200
    assert query(client, "SELECT idea_id FROM idea_tags") == []
    assert len(query(client, "SELECT id FROM ideas WHERE id = ?", (idea_id,))) == 1


def test_delete_other_users_tag_returns_404(client):
    tag_id = seed_tag(client, "theirs", user_id=2)
    assert client.delete(f"/tags/{tag_id}").status_code == 404
    assert len(query(client, "SELECT id FROM tags WHERE id = ?", (tag_id,))) == 1


# --- assignment -------------------------------------------------------------


def tag_ids_of(client, idea_id):
    return sorted(
        r[0] for r in query(
            client, "SELECT tag_id FROM idea_tags WHERE idea_id = ?", (idea_id,)
        )
    )


def test_put_tags_sets_the_full_set(client):
    idea_id = seed_ideas(client, [("espresso timer", "2026-03-04 10:00:00")])[0]
    a = seed_tag(client, "important", sort_order=0)
    b = seed_tag(client, "music", sort_order=1)

    res = client.put(f"/ideas/{idea_id}/tags", json={"tag_ids": [a, b]})
    assert res.status_code == 200
    assert [t["name"] for t in res.get_json()["tags"]] == ["important", "music"]
    assert tag_ids_of(client, idea_id) == sorted([a, b])


def test_put_tags_replaces_rather_than_appends(client):
    idea_id = seed_ideas(client, [("espresso timer", "2026-03-04 10:00:00")])[0]
    a = seed_tag(client, "important")
    b = seed_tag(client, "music", sort_order=1)
    client.put(f"/ideas/{idea_id}/tags", json={"tag_ids": [a]})
    client.put(f"/ideas/{idea_id}/tags", json={"tag_ids": [b]})
    assert tag_ids_of(client, idea_id) == [b]


def test_put_tags_is_idempotent(client):
    idea_id = seed_ideas(client, [("espresso timer", "2026-03-04 10:00:00")])[0]
    a = seed_tag(client, "important")
    client.put(f"/ideas/{idea_id}/tags", json={"tag_ids": [a]})
    client.put(f"/ideas/{idea_id}/tags", json={"tag_ids": [a]})
    assert tag_ids_of(client, idea_id) == [a]


def test_put_empty_tag_ids_clears_all_tags(client):
    idea_id = seed_ideas(client, [("espresso timer", "2026-03-04 10:00:00")])[0]
    a = seed_tag(client, "important")
    assign(client, idea_id, [a])
    res = client.put(f"/ideas/{idea_id}/tags", json={"tag_ids": []})
    assert res.status_code == 200
    assert res.get_json()["tags"] == []
    assert tag_ids_of(client, idea_id) == []


def test_put_tags_rejects_another_users_tag(client):
    idea_id = seed_ideas(client, [("espresso timer", "2026-03-04 10:00:00")])[0]
    mine = seed_tag(client, "mine", user_id=1)
    theirs = seed_tag(client, "theirs", user_id=2)

    res = client.put(f"/ideas/{idea_id}/tags", json={"tag_ids": [mine, theirs]})
    assert res.status_code == 400
    # Nothing written — the whole request is rejected, not partially applied.
    assert tag_ids_of(client, idea_id) == []


def test_put_tags_rejects_unknown_tag_id(client):
    idea_id = seed_ideas(client, [("espresso timer", "2026-03-04 10:00:00")])[0]
    res = client.put(f"/ideas/{idea_id}/tags", json={"tag_ids": [9999]})
    assert res.status_code == 400


def test_put_tags_on_another_users_idea_returns_404(client):
    idea_id = seed_ideas(client, [("theirs", "2026-03-04 10:00:00")], user_id=2)[0]
    a = seed_tag(client, "important")
    assert client.put(f"/ideas/{idea_id}/tags", json={"tag_ids": [a]}).status_code == 404


def test_create_idea_with_tag_ids(client, monkeypatch):
    # The capture path spawns an embedding thread; stub it so the test doesn't
    # reach for Ollama.
    monkeypatch.setattr(flask_app, "_embed_idea_async", lambda *a, **k: None)
    a = seed_tag(client, "important")
    res = client.post("/ideas", json={"content": "espresso timer", "tag_ids": [a]})
    assert res.status_code == 201
    assert tag_ids_of(client, res.get_json()["id"]) == [a]


def test_create_idea_with_invalid_tag_id_returns_400_and_saves_nothing(client, monkeypatch):
    monkeypatch.setattr(flask_app, "_embed_idea_async", lambda *a, **k: None)
    res = client.post("/ideas", json={"content": "espresso timer", "tag_ids": [9999]})
    assert res.status_code == 400
    assert query(client, "SELECT id FROM ideas") == []


# --- tag-filtered reads -----------------------------------------------------


def test_list_ideas_filters_by_tag(client):
    a, _b = seed_ideas(
        client,
        [("tagged one", "2026-03-04 10:00:00"), ("untagged", "2026-03-04 11:00:00")],
    )
    tag_id = seed_tag(client, "important")
    assign(client, a, [tag_id])

    body = client.get(f"/ideas?tag_id={tag_id}").get_json()
    assert [i["content"] for i in body["ideas"]] == ["tagged one"]
    assert body["total"] == 1


def test_list_ideas_unknown_tag_returns_empty_not_error(client):
    seed_ideas(client, [("espresso timer", "2026-03-04 10:00:00")])
    res = client.get("/ideas?tag_id=9999")
    assert res.status_code == 200
    assert res.get_json()["ideas"] == []


def test_list_ideas_tag_filter_respects_other_users(client):
    a = seed_ideas(client, [("theirs", "2026-03-04 10:00:00")], user_id=2)[0]
    tag_id = seed_tag(client, "shared-name", user_id=2)
    assign(client, a, [tag_id])
    body = client.get(f"/ideas?tag_id={tag_id}").get_json()
    assert body["ideas"] == []


def test_list_ideas_tag_filter_paginates(client):
    ids = seed_ideas(
        client,
        [(f"idea {n}", f"2026-03-04 10:{n:02d}:00") for n in range(5)],
    )
    tag_id = seed_tag(client, "important")
    for i in ids:
        assign(client, i, [tag_id])

    first = client.get(f"/ideas?tag_id={tag_id}&limit=2").get_json()
    assert len(first["ideas"]) == 2
    assert first["total"] == 5
    second = client.get(
        f"/ideas?tag_id={tag_id}&limit=2&before={first['next_before']}"
    ).get_json()
    assert len(second["ideas"]) == 2
    assert {i["id"] for i in first["ideas"]} & {i["id"] for i in second["ideas"]} == set()


def test_text_search_filters_by_tag(client):
    a, _b = seed_ideas(
        client,
        [
            ("espresso machine timer", "2026-03-04 10:00:00"),
            ("espresso beans order", "2026-03-04 11:00:00"),
        ],
    )
    tag_id = seed_tag(client, "important")
    assign(client, a, [tag_id])

    body = client.get(f"/ideas/search?q=espresso&tag_id={tag_id}").get_json()
    assert [i["content"] for i in body["ideas"]] == ["espresso machine timer"]
    assert body["total"] == 1


def test_text_search_without_tag_is_unfiltered(client):
    seed_ideas(
        client,
        [
            ("espresso machine timer", "2026-03-04 10:00:00"),
            ("espresso beans order", "2026-03-04 11:00:00"),
        ],
    )
    body = client.get("/ideas/search?q=espresso").get_json()
    assert body["total"] == 2


def store_embedding(client, idea_id, vec):
    conn = sqlite3.connect(client._db_path)
    conn.execute(
        "UPDATE ideas SET embedding = ? WHERE id = ?",
        (flask_app._pack_embedding(vec), idea_id),
    )
    conn.commit()
    conn.close()
    flask_app._invalidate_embedding_cache()


def test_semantic_search_filters_by_tag(client, monkeypatch):
    a, b = seed_ideas(
        client,
        [("first", "2026-03-04 10:00:00"), ("second", "2026-03-05 10:00:00")],
    )
    # Both sit near the query vector, so only the tag can separate them.
    store_embedding(client, a, [1.0, 0.0])
    store_embedding(client, b, [0.98, 0.2])
    monkeypatch.setattr(flask_app, "_ollama_embed", lambda texts: [[1.0, 0.0]])

    tag_id = seed_tag(client, "important")
    assign(client, b, [tag_id])

    res = client.post("/search", json={"query": "anything", "tag_id": tag_id})
    assert [r["id"] for r in res.get_json()["results"]] == [b]


def test_semantic_search_with_empty_tag_returns_no_results(client, monkeypatch):
    a = seed_ideas(client, [("first", "2026-03-04 10:00:00")])[0]
    store_embedding(client, a, [1.0, 0.0])
    monkeypatch.setattr(flask_app, "_ollama_embed", lambda texts: [[1.0, 0.0]])

    tag_id = seed_tag(client, "important")
    res = client.post("/search", json={"query": "anything", "tag_id": tag_id})
    assert res.status_code == 200
    assert res.get_json()["results"] == []


def test_semantic_search_honors_tag_and_exclude_ids_together(client, monkeypatch):
    a, b = seed_ideas(
        client,
        [("first", "2026-03-04 10:00:00"), ("second", "2026-03-05 10:00:00")],
    )
    store_embedding(client, a, [1.0, 0.0])
    store_embedding(client, b, [0.98, 0.2])
    monkeypatch.setattr(flask_app, "_ollama_embed", lambda texts: [[1.0, 0.0]])

    tag_id = seed_tag(client, "important")
    assign(client, a, [tag_id])
    assign(client, b, [tag_id])

    res = client.post(
        "/search", json={"query": "anything", "tag_id": tag_id, "exclude_ids": [a]}
    )
    assert [r["id"] for r in res.get_json()["results"]] == [b]
