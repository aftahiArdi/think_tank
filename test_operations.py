"""Operational metrics stay behind the server gate and only expose aggregates."""
import sqlite3

from flask import Flask, g, jsonify, request

import operations


def test_admin_snapshot_privacy_activity_and_errors(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("THINK_TANK_ADMINS", "synthetic-admin")
    db = tmp_path / "fixture.sqlite3"
    with sqlite3.connect(db) as conn:
        conn.execute("CREATE TABLE users (id INTEGER PRIMARY KEY)")
        conn.executemany("INSERT INTO users (id) VALUES (?)", [(101,), (102,), (103,)])
        operations.ensure_youtube_schema(conn.cursor())
        day = operations.datetime.now(operations.TZ).date().isoformat()
        operations.count_youtube_download(conn, day, 65536)
        operations.count_youtube_download(conn, day, 1024)
        conn.execute("CREATE TABLE shared_feed (idea_id INTEGER UNIQUE, shared_at TEXT)")
        operations.ensure_publication_schema(conn.cursor())
        conn.executemany("INSERT INTO shared_feed VALUES (?, ?)", [(1701, day), (1702, day)])
        conn.execute("DELETE FROM shared_feed WHERE idea_id = 1702")
    (tmp_path / "uploads").mkdir()

    app = Flask(__name__)
    valid = {"X-Internal-Key": "synthetic-key"}
    operations.register(app, db, "synthetic-key",
                        lambda: request.headers.get("X-Internal-Key") == "synthetic-key")

    @app.get("/ideas/<int:actor>")
    def ideas(actor):
        g.operations_actor = actor
        return jsonify({})

    @app.post("/upload")
    def upload():
        g.operations_actor = 101
        g.uploaded_file_bytes = 1234
        return jsonify({}), 201

    @app.get("/uploads/<path:filename>")
    def failing_file(filename):
        return jsonify({"secret": filename}), 503

    client = app.test_client()
    assert client.get("/_ops/summary", headers=valid).status_code == 404
    assert client.get("/_ops/summary", headers={"X-Think-Tank-Ops": "1"}).status_code == 404
    assert client.get("/ideas/101", headers=valid).status_code == 200
    assert client.get("/ideas/101", headers=valid).status_code == 200
    assert client.get("/ideas/102", headers=valid).status_code == 200
    assert client.get("/ideas/103").status_code == 200
    assert client.post("/upload", headers=valid).status_code == 201
    for _ in range(2):
        assert client.get("/uploads/private-account/private-file?token=secret-value").status_code == 503

    response = client.get("/_ops/summary", headers={**valid, "X-Think-Tank-Ops": "1"})
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "private, no-store"
    data = response.json
    assert data["registeredUsers"] == 3
    assert data["youtubeToday"] == {"downloads": 2, "bytes": 66560}
    assert data["publications"] == {"today": 2, "currentlyShared": 1}
    today, yesterday, *_ = data["days"]
    assert (today["active_users"], today["upload_bytes"], today["uploads"], today["errors"]) == (2, 1234, 1, 2)
    assert today["youtube"] == data["youtubeToday"]
    assert yesterday["active_users"] is None
    assert data["health"]["database"] == data["health"]["metrics"] == "healthy"
    assert len(data["recentErrors"]) == 1
    error = data["recentErrors"][0]
    assert set(error) == {"area", "events", "hour", "status"}
    assert (error["area"], error["status"], error["events"]) == ("Media", 503, 2)
    for private in ("private-account", "private-file", "secret-value", "synthetic-key", "fingerprint"):
        assert private not in response.get_data(as_text=True)
    assert "1701" not in response.get_data(as_text=True)
    assert "1702" not in response.get_data(as_text=True)
    with sqlite3.connect(tmp_path / "think_tank_metrics.sqlite3") as telemetry:
        assert telemetry.execute("SELECT COUNT(*) FROM daily_visitors").fetchone() == (2,)
        assert telemetry.execute("SELECT DISTINCT length(fingerprint) FROM daily_visitors").fetchall() == [(32,)]


def test_existing_finished_youtube_jobs_seed_totals_once():
    with sqlite3.connect(":memory:") as db:
        db.executescript('''
            CREATE TABLE music_jobs (idea_id, track, status);
            CREATE TABLE idea_media (id, idea_id, filename, media_type, file_size, created_at);
            INSERT INTO music_jobs VALUES
                (1, 'yt:abc12345678', 'done'), (2, 'yt:def12345678', 'error'),
                (3, 'sp:abc', 'done'), (1, 'yt:abc12345678.mp3', 'done');
            INSERT INTO idea_media VALUES
                (1, 1, 'fixture.yt-abc12345678.m4a', 'audio', 200, '2026-12-05 10:00:00'),
                (2, 2, 'fixture.yt-def12345678.m4a', 'audio', 400, '2026-12-05 10:00:00'),
                (3, 3, 'fixture.sp-abc.m4a', 'audio', 800, '2026-12-05 10:00:00'),
                (4, 1, 'fixture.yt-abc12345678.mp3', 'audio', 600, '2026-12-05 10:00:00');
        ''')
        operations.ensure_youtube_schema(db.cursor())
        operations.count_youtube_download(db, "2026-12-05", 42)
        operations.ensure_youtube_schema(db.cursor())
        assert db.execute("SELECT * FROM ops_youtube_daily").fetchall() == [("2026-12-05", 3, 842)]


def test_publications_backfill_and_count_one_share_per_idea_per_day():
    with sqlite3.connect(":memory:") as db:
        db.execute("CREATE TABLE shared_feed (idea_id INTEGER UNIQUE, shared_at TEXT)")
        db.execute("INSERT INTO shared_feed VALUES (1, '2026-12-05 08:00:00')")
        operations.ensure_publication_schema(db.cursor())
        db.execute("DELETE FROM shared_feed WHERE idea_id = 1")
        db.execute("INSERT INTO shared_feed VALUES (1, '2026-12-05 16:00:00')")
        db.execute("DELETE FROM shared_feed WHERE idea_id = 1")
        db.execute("INSERT INTO shared_feed VALUES (1, '2026-12-06 08:00:00')")
        operations.ensure_publication_schema(db.cursor())
        db.execute("DELETE FROM shared_feed WHERE idea_id = 1")
        assert db.execute(
            "SELECT day, COUNT(*) FROM ops_idea_publications GROUP BY day ORDER BY day"
        ).fetchall() == [("2026-12-05", 1), ("2026-12-06", 1)]
