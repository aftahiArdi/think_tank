"""Threads inside an idea: nested replies that stay out of the main feed, and
the location each one records."""

import json
import os
import sqlite3
import sys
from datetime import datetime, timedelta

import pytest

sys.path.insert(0, os.path.dirname(__file__))

import app as flask_app

HERE = os.path.dirname(__file__)


@pytest.fixture
def client(tmp_path, monkeypatch):
    db_path = str(tmp_path / "test.db")
    conn = sqlite3.connect(db_path)
    conn.execute(
        """CREATE TABLE ideas (
            id INTEGER PRIMARY KEY AUTOINCREMENT, content TEXT, timestamp DATETIME NOT NULL,
            embedding BLOB, media_type TEXT DEFAULT 'text', has_media INTEGER DEFAULT 0,
            starred INTEGER DEFAULT 0, category_id INTEGER, latitude REAL, longitude REAL,
            location_name TEXT, client_id TEXT, parent_id INTEGER, prompt TEXT,
            in_thread INTEGER NOT NULL DEFAULT 0,
            user_id INTEGER NOT NULL DEFAULT 1)"""
    )
    conn.execute("CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT, color TEXT)")
    conn.execute("CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT)")
    conn.execute("CREATE TABLE shared_feed (id INTEGER PRIMARY KEY, idea_id INTEGER)")
    conn.execute(
        "CREATE TABLE idea_media (id INTEGER PRIMARY KEY AUTOINCREMENT, idea_id INTEGER, "
        "filename TEXT, original_name TEXT, media_type TEXT, file_size INTEGER)"
    )
    conn.execute(
        "CREATE TABLE moods (id INTEGER PRIMARY KEY AUTOINCREMENT, mood_value INTEGER NOT NULL, "
        "timestamp DATETIME NOT NULL, user_id INTEGER NOT NULL DEFAULT 1, label TEXT, cause TEXT, idea_id INTEGER)"
    )
    conn.execute(
        """CREATE TABLE capsules (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL,
           content TEXT NOT NULL, prompt TEXT, created_at TEXT NOT NULL, unlock_on TEXT NOT NULL,
           idea_id INTEGER, seen INTEGER NOT NULL DEFAULT 0, notified INTEGER NOT NULL DEFAULT 0)"""
    )
    conn.execute("INSERT INTO users (id, username) VALUES (1, 'me'), (2, 'other')")
    cur = conn.cursor()
    flask_app._ensure_search_schema(cur)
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


def post(client, content, parent=None, thread=True):
    body = {"content": content}
    if parent is not None:
        body.update(parent_id=parent, thread=thread)
    res = client.post("/ideas", json=body)
    assert res.status_code == 201
    return res.get_json()["id"]


def feed(client, query=""):
    return client.get("/ideas" + query).get_json()


def thread(client, idea_id):
    return client.get(f"/ideas/{idea_id}/thread").get_json()


def test_nested_replies_come_back_with_their_parents(client):
    root = post(client, "root")
    a = post(client, "a", root)
    b = post(client, "b", a)
    got = {r["id"]: r["parent_id"] for r in thread(client, root)["replies"]}
    assert got == {a: root, b: a}
    assert thread(client, a)["parent"]["id"] == root


def test_thread_replies_stay_out_of_feed_and_are_counted(client):
    root = post(client, "root")
    post(client, "b", post(client, "a", root))
    data = feed(client)
    assert [i["id"] for i in data["ideas"]] == [root]
    assert data["total"] == 1
    assert data["ideas"][0]["reply_count"] == 2
    assert sum(client.get("/ideas/day-counts").get_json()["counts"].values()) == 1


def test_rewind_style_reply_still_shows_in_feed(client):
    root = post(client, "root")
    old = post(client, "to past me", root, thread=False)
    assert {i["id"] for i in feed(client)["ideas"]} == {root, old}


def test_thread_flag_without_a_valid_parent_is_a_normal_idea(client):
    lone = post(client, "lone", 9999)
    assert [i["id"] for i in feed(client)["ideas"]] == [lone]


def test_deleting_a_middle_reply_moves_its_replies_up(client):
    root = post(client, "root")
    a = post(client, "a", root)
    b = post(client, "b", a)
    assert client.delete(f"/ideas/{a}").status_code == 200
    assert {r["id"]: r["parent_id"] for r in thread(client, root)["replies"]} == {b: root}
    assert [i["id"] for i in feed(client)["ideas"]] == [root]


def test_deleting_the_idea_surfaces_its_replies(client):
    root = post(client, "root")
    a = post(client, "a", root)
    b = post(client, "b", a)
    client.delete(f"/ideas/{root}")
    assert [i["id"] for i in feed(client)["ideas"]] == [a]
    assert [r["id"] for r in thread(client, a)["replies"]] == [b]


def test_someone_elses_thread_is_not_visible(client, monkeypatch):
    root = post(client, "root")
    post(client, "a", root)
    monkeypatch.setattr(flask_app, "get_user_id", lambda: 2)
    assert client.get(f"/ideas/{root}/thread").status_code == 404


def where(client, idea_id):
    conn = sqlite3.connect(client._db_path)
    row = conn.execute("SELECT latitude, longitude FROM ideas WHERE id = ?", (idea_id,)).fetchone()
    conn.close()
    return tuple(row)


@pytest.fixture
def no_geocode(monkeypatch):
    monkeypatch.setattr(flask_app, "_enrich_location_async", lambda *a: None)


def test_thread_reply_stores_location(client, no_geocode):
    root = post(client, "root")
    res = client.post("/ideas", json={"content": "a", "parent_id": root, "thread": True,
                                      "latitude": 49.26, "longitude": -123.24})
    assert where(client, res.get_json()["id"]) == (49.26, -123.24)


def test_late_location_fills_a_blank_but_never_overwrites(client, no_geocode):
    a = post(client, "a", post(client, "root"))
    assert client.put(f"/ideas/{a}/location", json={"latitude": 49.26, "longitude": -123.24}).status_code == 200
    client.put(f"/ideas/{a}/location", json={"latitude": 1.0, "longitude": 2.0})
    assert where(client, a) == (49.26, -123.24)


def test_late_location_rejects_bad_input_and_other_users(client, no_geocode, monkeypatch):
    a = post(client, "a")
    assert client.put(f"/ideas/{a}/location", json={"latitude": 999, "longitude": 0}).status_code == 400
    monkeypatch.setattr(flask_app, "get_user_id", lambda: 2)
    assert client.put(f"/ideas/{a}/location", json={"latitude": 1, "longitude": 2}).status_code == 404
    assert where(client, a) == (None, None)
