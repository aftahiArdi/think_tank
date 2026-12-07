"""Tests for date-range filtering on /ideas and the /ideas/day-counts endpoint.

Covers the boundary behaviour that matters for the feed's range picker: ranges are
inclusive on both ends, they compose with the existing `before` cursor so pagination
works inside a range, and malformed input is rejected rather than silently returning
an empty list.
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
    # Every idea-returning endpoint now joins tags via _serialize_idea, so the
    # tables have to exist even for tests that never use them.
    flask_app._ensure_tags_schema(conn.cursor())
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


def seed(client, timestamps, user_id=1):
    conn = sqlite3.connect(client._db_path)
    conn.executemany(
        "INSERT INTO ideas (content, timestamp, user_id) VALUES (?, ?, ?)",
        [(f"idea at {t}", t, user_id) for t in timestamps],
    )
    conn.commit()
    conn.close()


def timestamps_of(res):
    return [i["timestamp"] for i in res.get_json()["ideas"]]


# --- range boundaries -------------------------------------------------------


def test_range_is_inclusive_on_both_ends(client):
    seed(client, [
        "2026-03-04 00:00:00",   # first instant of `from`
        "2026-03-07 12:00:00",
        "2026-03-11 23:59:59",   # last instant of `to`
    ])
    res = client.get("/ideas?from=2026-03-04&to=2026-03-11")
    assert res.status_code == 200
    assert set(timestamps_of(res)) == {
        "2026-03-04 00:00:00",
        "2026-03-07 12:00:00",
        "2026-03-11 23:59:59",
    }


def test_range_excludes_one_second_outside_each_boundary(client):
    seed(client, [
        "2026-03-03 23:59:59",   # one second before `from`
        "2026-03-04 00:00:00",
        "2026-03-11 23:59:59",
        "2026-03-12 00:00:00",   # one second after `to`
    ])
    res = client.get("/ideas?from=2026-03-04&to=2026-03-11")
    assert set(timestamps_of(res)) == {
        "2026-03-04 00:00:00",
        "2026-03-11 23:59:59",
    }


def test_single_day_range(client):
    seed(client, [
        "2026-03-03 22:00:00",
        "2026-03-04 09:00:00",
        "2026-03-04 21:00:00",
        "2026-03-05 01:00:00",
    ])
    res = client.get("/ideas?from=2026-03-04&to=2026-03-04")
    assert set(timestamps_of(res)) == {"2026-03-04 09:00:00", "2026-03-04 21:00:00"}


def test_from_alone_is_open_ended(client):
    seed(client, ["2026-03-01 10:00:00", "2026-03-05 10:00:00", "2026-03-09 10:00:00"])
    res = client.get("/ideas?from=2026-03-05")
    assert set(timestamps_of(res)) == {"2026-03-05 10:00:00", "2026-03-09 10:00:00"}


def test_to_alone_is_open_ended(client):
    seed(client, ["2026-03-01 10:00:00", "2026-03-05 10:00:00", "2026-03-09 10:00:00"])
    res = client.get("/ideas?to=2026-03-05")
    assert set(timestamps_of(res)) == {"2026-03-01 10:00:00", "2026-03-05 10:00:00"}


def test_empty_range_returns_empty_list(client):
    seed(client, ["2026-03-01 10:00:00"])
    res = client.get("/ideas?from=2026-05-01&to=2026-05-31")
    assert res.status_code == 200
    body = res.get_json()
    assert body["ideas"] == []
    assert body["next_before"] is None


# --- range + cursor pagination ---------------------------------------------


def test_range_paginates_with_before_cursor_without_gaps_or_duplicates(client):
    # 10 ideas inside the range, plus decoys on either side that must never appear.
    inside = [f"2026-03-{day:02d} 10:00:00" for day in range(4, 14)]
    seed(client, inside + ["2026-03-01 10:00:00", "2026-03-20 10:00:00"])

    collected = []
    cursor = None
    for _ in range(10):  # generous bound; loop should terminate well before this
        url = "/ideas?from=2026-03-04&to=2026-03-13&limit=3"
        if cursor:
            url += f"&before={cursor}"
        body = client.get(url).get_json()
        collected.extend(i["timestamp"] for i in body["ideas"])
        cursor = body["next_before"]
        if cursor is None:
            break

    assert cursor is None, "pagination did not terminate"
    assert len(collected) == len(set(collected)), "duplicate rows across pages"
    assert set(collected) == set(inside)


def test_before_cursor_cannot_escape_the_range(client):
    seed(client, ["2026-03-01 10:00:00", "2026-03-05 10:00:00"])
    # A cursor later than the range end must still not surface pre-range rows.
    res = client.get("/ideas?from=2026-03-04&to=2026-03-10&before=2026-03-09 00:00:00")
    assert timestamps_of(res) == ["2026-03-05 10:00:00"]


# --- validation -------------------------------------------------------------


@pytest.mark.parametrize("qs", [
    "from=notadate",
    "to=notadate",
    "from=2026-3-4",
    "from=03-04-2026",
    "to=2026-13-45x",
])
def test_malformed_dates_are_rejected(client, qs):
    res = client.get(f"/ideas?{qs}")
    assert res.status_code == 400
    assert "error" in res.get_json()


def test_reversed_range_is_rejected(client):
    res = client.get("/ideas?from=2026-03-11&to=2026-03-04")
    assert res.status_code == 400


# --- regression: unfiltered behaviour is unchanged --------------------------


def test_request_without_range_params_is_unchanged(client):
    seed(client, ["2026-03-01 10:00:00", "2026-03-05 10:00:00", "2026-03-09 10:00:00"])
    body = client.get("/ideas").get_json()
    assert len(body["ideas"]) == 3
    assert body["total"] == 3
    # Newest first, as before.
    assert timestamps_of(client.get("/ideas")) == [
        "2026-03-09 10:00:00",
        "2026-03-05 10:00:00",
        "2026-03-01 10:00:00",
    ]


def test_total_reflects_range_when_filtering(client):
    seed(client, ["2026-03-01 10:00:00", "2026-03-05 10:00:00", "2026-03-09 10:00:00"])
    body = client.get("/ideas?from=2026-03-05&to=2026-03-09").get_json()
    assert body["total"] == 2


# --- /ideas/day-counts ------------------------------------------------------


def test_day_counts_groups_by_day(client):
    seed(client, [
        "2026-03-04 09:00:00",
        "2026-03-04 18:00:00",
        "2026-03-04 22:00:00",
        "2026-03-06 09:00:00",
    ])
    res = client.get("/ideas/day-counts")
    assert res.status_code == 200
    assert res.get_json()["counts"] == {"2026-03-04": 3, "2026-03-06": 1}


def test_day_counts_omits_days_with_no_ideas(client):
    seed(client, ["2026-03-04 09:00:00", "2026-03-08 09:00:00"])
    counts = client.get("/ideas/day-counts").get_json()["counts"]
    assert "2026-03-05" not in counts
    assert sorted(counts) == ["2026-03-04", "2026-03-08"]


def test_day_counts_total_matches_idea_count(client):
    seed(client, [f"2026-03-{d:02d} 10:00:00" for d in range(1, 21)])
    counts = client.get("/ideas/day-counts").get_json()["counts"]
    assert sum(counts.values()) == 20


def test_day_counts_is_scoped_to_the_user(client):
    seed(client, ["2026-03-04 09:00:00"], user_id=1)
    seed(client, ["2026-03-05 09:00:00", "2026-03-06 09:00:00"], user_id=2)
    counts = client.get("/ideas/day-counts").get_json()["counts"]
    assert counts == {"2026-03-04": 1}


def test_day_counts_empty_history(client):
    assert client.get("/ideas/day-counts").get_json()["counts"] == {}
