"""Tests for the reflection features: reply-to-past-you threads, prompts on
captures, Rewind, the stats overview (word totals, weekly streak) and Wrapped.
Builds its own schema like test_tags.py, so the real notes.db is never touched."""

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
            location_name TEXT,
            in_thread INTEGER NOT NULL DEFAULT 0, client_id TEXT, parent_id INTEGER, prompt TEXT,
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


def seed(client, rows, user_id=1):
    conn = sqlite3.connect(client._db_path)
    ids = []
    for content, ts in rows:
        cur = conn.execute(
            "INSERT INTO ideas (content, timestamp, user_id) VALUES (?, ?, ?)", (content, ts, user_id)
        )
        ids.append(cur.lastrowid)
    conn.commit()
    conn.close()
    return ids


def days_ago(n, hour=12):
    d = datetime.now(flask_app.VANCOUVER_TZ).replace(tzinfo=None) - timedelta(days=n)
    return d.replace(hour=hour, minute=0, second=0).strftime("%Y-%m-%d %H:%M:%S")


# --- replies and prompts ------------------------------------------------------


def test_reply_links_to_parent_and_shows_in_thread(client):
    (parent,) = seed(client, [("old thought", days_ago(40))])
    res = client.post("/ideas", json={"content": "I see it differently now", "parent_id": parent})
    assert res.status_code == 201
    reply = res.get_json()["id"]

    assert client.get(f"/ideas/{reply}").get_json()["parent_id"] == parent
    thread = client.get(f"/ideas/{parent}/thread").get_json()
    assert [r["id"] for r in thread["replies"]] == [reply]
    assert client.get(f"/ideas/{reply}/thread").get_json()["parent"]["id"] == parent


def test_reply_to_someone_elses_note_saves_without_link(client):
    (theirs,) = seed(client, [("not mine", days_ago(40))], user_id=2)
    res = client.post("/ideas", json={"content": "sneaky", "parent_id": theirs})
    assert res.status_code == 201
    assert client.get(f"/ideas/{res.get_json()['id']}").get_json()["parent_id"] is None


def test_thread_of_another_users_note_is_404(client):
    (theirs,) = seed(client, [("not mine", days_ago(40))], user_id=2)
    assert client.get(f"/ideas/{theirs}/thread").status_code == 404


def test_prompt_is_stored_and_trimmed(client):
    res = client.post("/ideas", json={"content": "answer", "prompt": "  What went well?  "})
    idea = client.get(f"/ideas/{res.get_json()['id']}").get_json()
    assert idea["prompt"] == "What went well?"


def test_non_string_prompt_and_bool_parent_are_ignored(client):
    res = client.post("/ideas", json={"content": "x", "prompt": 5, "parent_id": True})
    idea = client.get(f"/ideas/{res.get_json()['id']}").get_json()
    assert idea["prompt"] is None and idea["parent_id"] is None


# --- rewind -------------------------------------------------------------------


def test_rewind_skips_recent_notes_and_other_users(client):
    seed(client, [("fresh", days_ago(0)), ("yesterday", days_ago(1))])
    seed(client, [("theirs", days_ago(50))], user_id=2)
    old = seed(client, [("old one", days_ago(50))])
    items = client.get("/ideas/rewind?first=1").get_json()["items"]
    assert [i["idea"]["id"] for i in items] == old


def test_rewind_first_batch_includes_anchor_dates(client):
    today = datetime.now(flask_app.VANCOUVER_TZ).date()
    three_months = flask_app._months_ago(today, 3).strftime("%Y-%m-%d 09:00:00")
    (anchor,) = seed(client, [("three months back", three_months)])
    seed(client, [(f"filler {n}", days_ago(10 + n)) for n in range(5)])
    items = client.get("/ideas/rewind?first=1").get_json()["items"]
    hit = [i for i in items if i["idea"]["id"] == anchor]
    assert hit and hit[0]["reason"] == "3 months ago today"


def test_rewind_first_card_is_random(client):
    seed(client, [(f"note {n}", days_ago(10 + n)) for n in range(30)])
    firsts = {client.get("/ideas/rewind?first=1").get_json()["items"][0]["idea"]["id"] for _ in range(12)}
    assert len(firsts) > 3


def test_rewind_excludes_seen_and_reports_exhausted(client):
    ids = seed(client, [(f"n{n}", days_ago(10 + n)) for n in range(3)])
    body = client.get(f"/ideas/rewind?exclude={ids[0]},{ids[1]}").get_json()
    assert [i["idea"]["id"] for i in body["items"]] == [ids[2]]
    assert body["exhausted"] is True


def test_rewind_counts_replies(client):
    (parent,) = seed(client, [("old", days_ago(30))])
    client.post("/ideas", json={"content": "reply", "parent_id": parent})
    item = client.get(f"/ideas/rewind").get_json()["items"][0]
    assert item["idea"]["id"] == parent and item["reply_count"] == 1


def test_months_ago_clamps_to_month_end():
    from datetime import date
    assert flask_app._months_ago(date(2026, 3, 31), 1) == date(2026, 2, 28)
    assert flask_app._months_ago(date(2026, 1, 15), 13) == date(2024, 12, 15)


# --- stats overview -------------------------------------------------------------


def test_overview_counts_words_and_days(client):
    seed(client, [("one two three", days_ago(2)), ("four five", days_ago(2)), ("six", days_ago(5))])
    s = client.get("/stats/overview").get_json()
    assert s["total"] == 3 and s["total_words"] == 6 and s["active_days"] == 2
    assert s["days"][days_ago(2)[:10]] == [2, 5]


def test_overview_empty_user(client):
    assert client.get("/stats/overview").get_json() == {"empty": True}


def test_weekly_streak_counts_consecutive_qualifying_weeks(client):
    today = datetime.now(flask_app.VANCOUVER_TZ).date()
    monday = today - timedelta(days=today.weekday())
    rows = []
    for weeks_back in (1, 2):  # two full past weeks with 3 writing days each
        start = monday - timedelta(days=7 * weeks_back)
        rows += [("x", (start + timedelta(days=d)).strftime("%Y-%m-%d 10:00:00")) for d in (0, 2, 4)]
    start = monday - timedelta(days=21)  # a week with only 2 days breaks the chain
    rows += [("x", (start + timedelta(days=d)).strftime("%Y-%m-%d 10:00:00")) for d in (0, 1)]
    seed(client, rows)
    w = client.get("/stats/overview").get_json()["weekly"]
    assert w["streak"] == 2 and w["longest"] == 2 and w["good_weeks"] == 2


# --- wrapped -------------------------------------------------------------------


def test_wrapped_summarises_month_and_previous(client):
    seed(client, [
        ("first of march, short", "2026-03-02 09:00:00"),
        ("a much longer note about everything going on this month", "2026-03-03 21:00:00"),
        ("last one", "2026-03-03 22:00:00"),
        ("feb note", "2026-02-10 10:00:00"),
    ])
    w = client.get("/stats/wrapped?month=2026-03").get_json()
    assert w["ideas"] == 3 and w["active_days"] == 2 and w["longest_run"] == 2
    assert w["previous"] == {"ideas": 1, "words": 2}
    assert w["longest_note"]["words"] == 10
    assert w["first_note"]["snippet"].startswith("first of march")
    assert w["busiest_day"]["date"] == "2026-03-03"
    assert "2026-02" in w["available"]


def test_wrapped_empty_month(client):
    w = client.get("/stats/wrapped?month=2025-01").get_json()
    assert w["empty"] is True and w["month"] == "2025-01"

# --- prompts file ---------------------------------------------------------------


def test_prompt_list_is_well_formed():
    with open(os.path.join(HERE, "frontend", "lib", "reflection-prompts.json")) as f:
        prompts = json.load(f)
    assert len(prompts) >= 30
    assert len({p["id"] for p in prompts}) == len(prompts)
    assert all(p["text"] and p["method"] and p["source"] for p in prompts)


def test_overview_accepts_date_only_timestamp(client):
    seed(client, [("a", "2026-12-01"), ("b", "2026-12-01 09:30:00")])
    s = client.get("/stats/overview").get_json()
    assert (s["total"], s["active_days"], s["hours"][9], s["hours"][0]) == (2, 1, 1, 1)
