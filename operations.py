"""Private operational counters. The admin response contains aggregates only."""
import hmac
import os
import shutil
import sqlite3
from contextlib import closing
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path
from zoneinfo import ZoneInfo

from flask import g, jsonify, request

TZ = ZoneInfo("America/Vancouver")
SCHEMA = """
CREATE TABLE IF NOT EXISTS started (id INTEGER PRIMARY KEY CHECK (id = 1), at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS daily (
    day TEXT PRIMARY KEY,
    active_users INTEGER NOT NULL DEFAULT 0,
    upload_bytes INTEGER NOT NULL DEFAULT 0,
    uploads INTEGER NOT NULL DEFAULT 0,
    errors INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS daily_visitors (
    day TEXT NOT NULL,
    fingerprint BLOB NOT NULL,
    PRIMARY KEY (day, fingerprint)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS error_buckets (
    hour TEXT NOT NULL,
    area TEXT NOT NULL,
    status INTEGER NOT NULL,
    events INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (hour, area, status)
) WITHOUT ROWID;
"""


def _error_area(rule):
    if rule.startswith("/auth"):
        return "Sign-in"
    if rule == "/upload" or rule.startswith(("/uploads", "/stickers", "/profile/avatar")):
        return "Media"
    if rule.startswith(("/ideas", "/add_note", "/tags", "/categories")):
        return "Notes"
    if rule.startswith(("/feed", "/profile", "/leaderboard")):
        return "Sharing"
    if rule.startswith(("/music", "/library", "/links")):
        return "Library"
    return "API"


def _utc_hour(value):
    return value.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:00:00Z")



def ensure_youtube_schema(cursor):
    # Seed once from finished jobs with attachments still on record. The main
    # database transaction also serializes initialization across processes.
    existed = cursor.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ops_youtube_daily'"
    ).fetchone()
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS ops_youtube_daily (
            day TEXT PRIMARY KEY,
            downloads INTEGER NOT NULL,
            saved_bytes INTEGER NOT NULL
        )
    ''')
    if existed or not cursor.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'music_jobs'"
    ).fetchone():
        return
    cursor.execute('''
        INSERT INTO ops_youtube_daily (day, downloads, saved_bytes)
        SELECT substr(m.created_at, 1, 10), COUNT(*), COALESCE(SUM(m.file_size), 0)
        FROM music_jobs j JOIN idea_media m ON m.id = (
            SELECT MIN(candidate.id) FROM idea_media candidate
            WHERE candidate.idea_id = j.idea_id AND candidate.media_type = 'audio'
              AND substr(candidate.filename, -19) = '.yt-' || substr(j.track, 4, 11) ||
                CASE WHEN substr(j.track, -4) = '.mp3' THEN '.mp3' ELSE '.m4a' END
        )
        WHERE j.status = 'done' AND j.track LIKE 'yt:%' AND date(m.created_at) IS NOT NULL
        GROUP BY substr(m.created_at, 1, 10)
    ''')


def count_youtube_download(conn, day, size):
    # This runs in the same transaction that commits the completed media item.
    conn.execute('''
        INSERT INTO ops_youtube_daily (day, downloads, saved_bytes) VALUES (?, 1, ?)
        ON CONFLICT(day) DO UPDATE SET
            downloads = downloads + 1, saved_bytes = saved_bytes + excluded.saved_bytes
    ''', (day, size))


def ensure_publication_schema(cursor):
    existed = cursor.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ops_idea_publications'"
    ).fetchone()
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS ops_idea_publications (
            day TEXT NOT NULL,
            idea_id INTEGER NOT NULL,
            PRIMARY KEY (day, idea_id)
        ) WITHOUT ROWID
    ''')
    cursor.execute('''
        CREATE TRIGGER IF NOT EXISTS ops_idea_published
        AFTER INSERT ON shared_feed
        WHEN date(NEW.shared_at) IS NOT NULL
        BEGIN
            INSERT INTO ops_idea_publications (day, idea_id)
            VALUES (substr(NEW.shared_at, 1, 10), NEW.idea_id)
            ON CONFLICT(day, idea_id) DO NOTHING;
        END
    ''')
    if not existed:
        cursor.execute('''
            INSERT OR IGNORE INTO ops_idea_publications (day, idea_id)
            SELECT substr(shared_at, 1, 10), idea_id FROM shared_feed
            WHERE date(shared_at) IS NOT NULL
        ''')


def _health(db, uploads, since, today):
    publications = None
    try:
        with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True, timeout=1)) as conn:
            registered_users = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
            youtube = {day: {"downloads": count, "bytes": size} for day, count, size in conn.execute(
                "SELECT day, downloads, saved_bytes FROM ops_youtube_daily WHERE day >= ?", (since,))}
            try:
                publications = {
                    "today": conn.execute(
                        "SELECT COUNT(*) FROM ops_idea_publications WHERE day = ?", (today,)
                    ).fetchone()[0],
                    "currentlyShared": conn.execute("SELECT COUNT(*) FROM shared_feed").fetchone()[0],
                }
            except sqlite3.Error:
                pass  # A database awaiting the publication migration still reports its other metrics.
    except sqlite3.Error:
        registered_users = None
        youtube = None

    try:
        storage = shutil.disk_usage(uploads)
        free_percent = round(100 * storage.free / storage.total)
        storage_status = "warning" if storage.free / storage.total < 0.10 else "healthy"
    except (OSError, ZeroDivisionError):
        free_percent = None
        storage_status = "unavailable"

    return {
        "database": "healthy" if registered_users is not None else "unavailable",
        "storage": storage_status,
        "storageFreePercent": free_percent,
    }, registered_users, youtube, publications


def register(app, db_path, internal_key, has_internal_key):
    if not internal_key or not os.environ.get("THINK_TANK_ADMINS", "").strip():
        return

    db = Path(db_path).resolve()
    uploads = Path("uploads").resolve()
    metrics = db.with_name("think_tank_metrics.sqlite3")

    def connect():
        conn = sqlite3.connect(metrics, timeout=0.25)
        conn.row_factory = sqlite3.Row
        return conn

    @lru_cache(maxsize=2)
    def prepare(day):
        now = datetime.now(TZ)
        metrics.touch(mode=0o600, exist_ok=True)
        with closing(connect()) as conn, conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.executescript(SCHEMA)
            conn.execute("INSERT OR IGNORE INTO started VALUES (1, ?)", (now.isoformat(),))
            conn.execute("DELETE FROM daily_visitors WHERE day < ?", (day,))
            cutoff = (now.date() - timedelta(days=29)).isoformat()
            conn.execute("DELETE FROM daily WHERE day < ?", (cutoff,))
            conn.execute("DELETE FROM error_buckets WHERE hour < ?", (_utc_hour(now - timedelta(days=7)),))

    @lru_cache(maxsize=2048)
    def count_visitor(day, fingerprint):
        with closing(connect()) as conn, conn:
            inserted = conn.execute(
                "INSERT OR IGNORE INTO daily_visitors VALUES (?, ?)", (day, fingerprint)
            ).rowcount
            if inserted:
                conn.execute("""
                    INSERT INTO daily (day, active_users) VALUES (?, 1)
                    ON CONFLICT(day) DO UPDATE SET active_users = active_users + 1
                """, (day,))

    @app.after_request
    def collect_operations(response):
        rule = request.url_rule
        if rule is None or rule.endpoint == "operations_summary":
            return response
        status = response.status_code
        success = 200 <= status < 400
        uploaded = g.get("uploaded_file_bytes") if success else None
        actor = g.get("operations_actor") if success and has_internal_key() else None
        error = 500 <= status <= 599
        if actor is None and uploaded is None and not error:
            return response

        now = datetime.now(TZ)
        day = now.date().isoformat()
        try:
            prepare(day)
            if actor is not None:
                fingerprint = hmac.digest(internal_key.encode(), f"think-tank-active:{day}:{actor}".encode(), "sha256")
                count_visitor(day, fingerprint)
            if uploaded is not None or error:
                with closing(connect()) as conn, conn:
                    conn.execute("""
                        INSERT INTO daily (day, upload_bytes, uploads, errors) VALUES (?, ?, ?, ?)
                        ON CONFLICT(day) DO UPDATE SET
                            upload_bytes = upload_bytes + excluded.upload_bytes,
                            uploads = uploads + excluded.uploads, errors = errors + excluded.errors
                    """, (day, uploaded or 0, int(uploaded is not None), int(error)))
                    if error:
                        conn.execute("""
                            INSERT INTO error_buckets (hour, area, status) VALUES (?, ?, ?)
                            ON CONFLICT(hour, area, status) DO UPDATE SET events = events + 1
                        """, (_utc_hour(now), _error_area(rule.rule), status))
        except (sqlite3.Error, OSError):
            app.logger.warning("Operational counters could not be recorded")
        return response

    @app.get("/_ops/summary")
    def operations_summary():
        # Only the server-rendered admin page supplies this marker. The generic
        # Flask proxy constructs its own headers, so browser callers cannot set it.
        if not has_internal_key() or request.headers.get("X-Think-Tank-Ops") != "1":
            return jsonify({"error": "Not found"}), 404

        now = datetime.now(TZ)
        days = [(now.date() - timedelta(days=offset)).isoformat() for offset in range(7)]
        health, registered_users, youtube, publications = _health(db, uploads, days[-1], days[0])
        daily_youtube = {day: youtube.get(day, {"downloads": 0, "bytes": 0}) for day in days} if youtube is not None else {}
        payload = {"observedAt": now.isoformat(), "health": health, "registeredUsers": registered_users,
                   "youtubeToday": daily_youtube.get(days[0]), "publications": publications,
                   "startedAt": None, "days": [], "recentErrors": []}
        try:
            prepare(days[0])
            with closing(connect()) as conn:
                conn.execute("BEGIN")
                started = datetime.fromisoformat(conn.execute("SELECT at FROM started").fetchone()[0])
                observed_from = started.date().isoformat()
                rows = {r["day"]: dict(r) for r in conn.execute(
                    "SELECT day, active_users, upload_bytes, uploads, errors FROM daily WHERE day >= ?",
                    (days[-1],))}
                payload["days"] = [
                    {"day": day, "active_users": None, "upload_bytes": None, "uploads": None, "errors": None}
                    if day < observed_from else rows.get(
                        day, {"day": day, "active_users": 0, "upload_bytes": 0, "uploads": 0, "errors": 0})
                    for day in days
                ]
                for row in payload["days"]:
                    row["youtube"] = daily_youtube.get(row["day"])
                payload["recentErrors"] = [dict(r) for r in conn.execute("""
                    SELECT hour, area, status, events FROM error_buckets WHERE hour >= ?
                    ORDER BY hour DESC, area, status LIMIT 40
                """, (_utc_hour(now.astimezone(timezone.utc) - timedelta(hours=23)),))]
                payload["startedAt"] = started.isoformat()
            health["metrics"] = "healthy"
        except (sqlite3.Error, OSError, ValueError):
            health["metrics"] = "unavailable"
        response = jsonify(payload)
        response.headers["Cache-Control"] = "private, no-store"
        return response
