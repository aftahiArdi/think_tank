"""Private operational counters. The admin response contains aggregates only."""
import hmac
import os
import shutil
import sqlite3
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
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
CREATE TABLE IF NOT EXISTS hourly (
    day TEXT NOT NULL,
    hour INTEGER NOT NULL,
    active_users INTEGER NOT NULL DEFAULT 0,
    views INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, hour)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS hourly_visitors (
    day TEXT NOT NULL,
    hour INTEGER NOT NULL,
    fingerprint BLOB NOT NULL,
    PRIMARY KEY (day, hour, fingerprint)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS screen_views (
    day TEXT NOT NULL,
    screen TEXT NOT NULL,
    views INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, screen)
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


# Screens the app reports when opened (POST /ops/view). Anything else is refused,
# so the table can't fill with arbitrary text.
SCREENS = ("ideas", "search", "feed", "library", "rewind", "stats", "note", "post", "day", "wrapped")
HISTORY_DAYS = 30
HEATMAP_DAYS = 28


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


# Every kind of activity, each as a query for its Vancouver-time timestamps.
# Only counts leave this module; no account, note or text is ever returned.
ACTIVITY = (
    ("notes", "Notes", "SELECT timestamp AS t, user_id AS u FROM ideas WHERE in_thread = 0 AND parent_id IS NULL"),
    ("threadReplies", "Thread replies", "SELECT timestamp AS t, user_id AS u FROM ideas WHERE in_thread = 1"),
    ("rewindReplies", "Replies to past notes",
     "SELECT timestamp AS t, user_id AS u FROM ideas WHERE in_thread = 0 AND parent_id IS NOT NULL"),
    ("published", "Shared to feed", "SELECT shared_at AS t, user_id AS u FROM shared_feed"),
    ("stars", "Feed stars", "SELECT starred_at AS t, user_id AS u FROM feed_stars"),
    ("moods", "Moods logged", "SELECT timestamp AS t, user_id AS u FROM moods"),
    ("uploads", "Photos, videos, files", "SELECT m.created_at AS t, i.user_id AS u FROM idea_media m "
     "JOIN ideas i ON i.id = m.idea_id WHERE m.filename NOT GLOB '*.yt-*' AND m.filename NOT GLOB '*.sp-*'"),
    ("songs", "Songs downloaded", "SELECT m.created_at AS t, i.user_id AS u FROM idea_media m "
     "JOIN ideas i ON i.id = m.idea_id WHERE m.media_type = 'audio' "
     "AND (m.filename GLOB '*.yt-*' OR m.filename GLOB '*.sp-*')"),
    ("stickers", "Stickers made", "SELECT created_at AS t, user_id AS u FROM stickers"),
    ("capsules", "Time capsules sealed", "SELECT created_at AS t, user_id AS u FROM capsules"),
    ("signups", "New accounts", "SELECT created_at AS t, id AS u FROM users"),
)


def excluded_usernames():
    """The admins: the console shows what everyone else does, not them."""
    return tuple(sorted({n.strip().lower() for n in os.environ.get("THINK_TANK_ADMINS", "").split(",") if n.strip()}))


def _not_admin(column):
    names = excluded_usernames()
    if not names:
        return "1", ()
    return (f"{column} NOT IN (SELECT id FROM users WHERE lower(username) IN ({','.join('?' * len(names))}))", names)


def _content_activity(db, since, today):
    """Per-day, per-hour and weekday-by-hour counts of every kind of activity,
    all accounts pooled. A kind whose table doesn't exist yet counts as zero."""
    heat_since = (date.fromisoformat(today) - timedelta(days=HEATMAP_DAYS - 1)).isoformat()
    out = {"kinds": [{"key": k, "label": label} for k, label, _ in ACTIVITY],
           "byDay": {}, "writers": {}, "byHour": {}, "heatmap": {}}
    try:
        conn = sqlite3.connect(db.as_uri() + "?mode=ro", uri=True, timeout=1)
    except sqlite3.Error:
        return None
    with closing(conn):
        for key, _, query in ACTIVITY:
            try:
                rows = conn.execute(
                    f"SELECT substr(t, 1, 10), CAST(strftime('%H', t) AS INTEGER), strftime('%w', t), COUNT(*) "
                    f"FROM ({query}) "
                    f"WHERE t >= ? AND strftime('%H', t) IS NOT NULL AND {_not_admin('u')[0]} GROUP BY 1, 2",
                    (since, *_not_admin('u')[1])).fetchall()
            except sqlite3.Error:
                continue
            for day, hour, weekday, n in rows:
                out["byDay"].setdefault(day, {}).setdefault(key, 0)
                out["byDay"][day][key] += n
                if day == today:
                    out["byHour"][hour] = out["byHour"].get(hour, 0) + n
                if day >= heat_since and key != "signups":
                    cell = (int(weekday), hour)
                    out["heatmap"][cell] = out["heatmap"].get(cell, 0) + n
        try:
            # Shares that were later unshared leave shared_feed but stay in this log.
            for day, n in conn.execute(
                    "SELECT p.day, COUNT(*) FROM ops_idea_publications p JOIN ideas i ON i.id = p.idea_id "
                    f"WHERE p.day >= ? AND {_not_admin('i.user_id')[0]} GROUP BY p.day", (since, *_not_admin('i.user_id')[1])):
                out["byDay"].setdefault(day, {})["published"] = n
        except sqlite3.Error:
            pass
        try:
            out["writers"] = dict(conn.execute(
                "SELECT substr(timestamp, 1, 10) d, COUNT(DISTINCT user_id) FROM ideas "
                f"WHERE timestamp >= ? AND {_not_admin('user_id')[0]} GROUP BY d", (since, *_not_admin('user_id')[1])))
        except sqlite3.Error:
            pass
    return out


def _health(db, uploads, since, today):
    publications = None
    try:
        with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True, timeout=1)) as conn:
            where, args = _not_admin("id")
            registered_users = conn.execute(f"SELECT COUNT(*) FROM users WHERE {where}", args).fetchone()[0]
            youtube = {day: {"downloads": count, "bytes": size} for day, count, size in conn.execute(
                "SELECT day, downloads, saved_bytes FROM ops_youtube_daily WHERE day >= ?", (since,))}
            try:
                where, args = _not_admin("i.user_id")
                publications = {
                    "today": conn.execute(
                        "SELECT COUNT(*) FROM ops_idea_publications p JOIN ideas i ON i.id = p.idea_id "
                        f"WHERE p.day = ? AND {where}", (today, *args)).fetchone()[0],
                    "currentlyShared": conn.execute(
                        f"SELECT COUNT(*) FROM shared_feed s JOIN ideas i ON i.id = s.idea_id WHERE {where}",
                        args).fetchone()[0],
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


def register(app, db_path, internal_key, has_internal_key, current_user=None):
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
            # Hour-by-hour counting began later than the daily totals.
            conn.execute("CREATE TABLE IF NOT EXISTS started_hourly (id INTEGER PRIMARY KEY CHECK (id = 1), at TEXT NOT NULL)")
            conn.execute("INSERT OR IGNORE INTO started_hourly VALUES (1, ?)", (now.isoformat(),))
            conn.execute("DELETE FROM daily_visitors WHERE day < ?", (day,))
            conn.execute("DELETE FROM hourly_visitors WHERE day < ?", (day,))
            cutoff = (now.date() - timedelta(days=HISTORY_DAYS + 60)).isoformat()
            for table in ("daily", "hourly", "screen_views"):
                conn.execute(f"DELETE FROM {table} WHERE day < ?", (cutoff,))
            conn.execute("DELETE FROM error_buckets WHERE hour < ?", (_utc_hour(now - timedelta(days=7)),))

    @lru_cache(maxsize=4)
    def admin_ids(day):
        names = excluded_usernames()
        if not names:
            return frozenset()
        try:
            with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True, timeout=1)) as conn:
                return frozenset(r[0] for r in conn.execute(
                    f"SELECT id FROM users WHERE lower(username) IN ({','.join('?' * len(names))})", names))
        except sqlite3.Error:
            return frozenset()

    @lru_cache(maxsize=4096)
    def count_visitor(day, hour, fingerprint):
        # Fingerprints are a keyed hash of the account and day, kept only for
        # today so each person counts once; earlier days keep just the totals.
        with closing(connect()) as conn, conn:
            inserted = conn.execute(
                "INSERT OR IGNORE INTO daily_visitors VALUES (?, ?)", (day, fingerprint)
            ).rowcount
            if inserted:
                conn.execute("""
                    INSERT INTO daily (day, active_users) VALUES (?, 1)
                    ON CONFLICT(day) DO UPDATE SET active_users = active_users + 1
                """, (day,))
            if conn.execute(
                "INSERT OR IGNORE INTO hourly_visitors VALUES (?, ?, ?)", (day, hour, fingerprint)
            ).rowcount:
                conn.execute("""
                    INSERT INTO hourly (day, hour, active_users) VALUES (?, ?, 1)
                    ON CONFLICT(day, hour) DO UPDATE SET active_users = active_users + 1
                """, (day, hour))

    @app.after_request
    def collect_operations(response):
        rule = request.url_rule
        if rule is None or rule.endpoint in ("operations_summary",):
            return response
        status = response.status_code
        success = 200 <= status < 400
        uploaded = g.get("uploaded_file_bytes") if success else None
        actor = g.get("operations_actor") if success and has_internal_key() else None
        if g.get("operations_actor") in admin_ids(datetime.now(TZ).date().isoformat()):
            actor = uploaded = None  # the console leaves out the admins' own use; errors still count
        error = 500 <= status <= 599
        if actor is None and uploaded is None and not error:
            return response

        now = datetime.now(TZ)
        day = now.date().isoformat()
        try:
            prepare(day)
            if actor is not None:
                fingerprint = hmac.digest(internal_key.encode(), f"think-tank-active:{day}:{actor}".encode(), "sha256")
                count_visitor(day, now.hour, fingerprint)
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

    @app.post("/ops/view")
    def operations_view():
        # The app reports which screen was opened. Only the screen name and the
        # hour are stored, never who opened it or which note.
        user = current_user() if current_user else g.get("operations_actor")
        if user is None:
            return jsonify({"error": "Unauthorized"}), 401
        screen = (request.get_json(silent=True) or {}).get("screen")
        if screen not in SCREENS:
            return jsonify({"error": "Unknown screen"}), 400
        now = datetime.now(TZ)
        day = now.date().isoformat()
        if user in admin_ids(day):
            return "", 204
        try:
            prepare(day)
            with closing(connect()) as conn, conn:
                conn.execute("""
                    INSERT INTO hourly (day, hour, views) VALUES (?, ?, 1)
                    ON CONFLICT(day, hour) DO UPDATE SET views = views + 1
                """, (day, now.hour))
                conn.execute("""
                    INSERT INTO screen_views (day, screen, views) VALUES (?, ?, 1)
                    ON CONFLICT(day, screen) DO UPDATE SET views = views + 1
                """, (day, screen))
        except (sqlite3.Error, OSError):
            app.logger.warning("Screen view could not be recorded")
        return "", 204

    @app.get("/_ops/summary")
    def operations_summary():
        # Only the server-rendered admin page supplies this marker. The generic
        # Flask proxy constructs its own headers, so browser callers cannot set it.
        if not has_internal_key() or request.headers.get("X-Think-Tank-Ops") != "1":
            return jsonify({"error": "Not found"}), 404

        now = datetime.now(TZ)
        days = [(now.date() - timedelta(days=offset)).isoformat() for offset in range(HISTORY_DAYS)]
        health, registered_users, youtube, publications = _health(db, uploads, days[-1], days[0])
        daily_youtube = {day: youtube.get(day, {"downloads": 0, "bytes": 0}) for day in days} if youtube is not None else {}
        payload = {"observedAt": now.isoformat(), "health": health, "registeredUsers": registered_users,
                   "youtubeToday": daily_youtube.get(days[0]), "publications": publications,
                   "startedAt": None, "viewsStartedAt": None, "days": [], "recentErrors": [],
                   "hours": [], "usageHeatmap": [], "writingHeatmap": [], "screens": [], "activityKinds": [],
                   "heatmapDays": HEATMAP_DAYS}
        content = _content_activity(db, days[-1], days[0])
        try:
            prepare(days[0])
            with closing(connect()) as conn:
                conn.execute("BEGIN")
                started = datetime.fromisoformat(conn.execute("SELECT at FROM started").fetchone()[0])
                observed_from = started.date().isoformat()
                rows = {r["day"]: dict(r) for r in conn.execute(
                    "SELECT day, active_users, upload_bytes, uploads, errors FROM daily WHERE day >= ?",
                    (days[-1],))}
                views = dict(conn.execute(
                    "SELECT day, SUM(views) FROM hourly WHERE day >= ? GROUP BY day", (days[-1],)))
                first_view = conn.execute(
                    "SELECT MIN(day) FROM screen_views").fetchone()[0]
                payload["viewsStartedAt"] = first_view
                payload["startedHourly"] = conn.execute("SELECT at FROM started_hourly").fetchone()[0]
                today_hours = {r["hour"]: r for r in conn.execute(
                    "SELECT hour, active_users, views FROM hourly WHERE day = ?", (days[0],))}
                notes_by_hour = (content or {}).get("byHour", {})
                payload["hours"] = [{
                    "hour": h,
                    "active_users": today_hours[h]["active_users"] if h in today_hours else 0,
                    "views": today_hours[h]["views"] if h in today_hours else 0,
                    "activity": notes_by_hour.get(h, 0),
                } for h in range(24)]
                heat_since = (now.date() - timedelta(days=HEATMAP_DAYS - 1)).isoformat()
                usage = {}
                for r in conn.execute(
                        "SELECT day, hour, active_users, views FROM hourly WHERE day >= ?", (heat_since,)):
                    # %w numbering (0 = Sunday) to match the writing heatmap
                    weekday = (date.fromisoformat(r["day"]).weekday() + 1) % 7
                    cell = usage.setdefault((weekday, r["hour"]), [0, 0])
                    cell[0] += r["active_users"]
                    cell[1] += r["views"]
                payload["usageHeatmap"] = [
                    {"weekday": w, "hour": h, "value": a, "views": v} for (w, h), (a, v) in usage.items()]
                week = days[6]
                payload["screens"] = [
                    {"screen": r[0], "week": r[1], "today": r[2]} for r in conn.execute(
                        "SELECT screen, SUM(views), SUM(CASE WHEN day = ? THEN views ELSE 0 END) "
                        "FROM screen_views WHERE day >= ? GROUP BY screen ORDER BY 2 DESC", (days[0], week))]
                payload["days"] = [
                    {"day": day, "active_users": None, "upload_bytes": None, "uploads": None, "errors": None}
                    if day < observed_from else rows.get(
                        day, {"day": day, "active_users": 0, "upload_bytes": 0, "uploads": 0, "errors": 0})
                    for day in days
                ]
                for row in payload["days"]:
                    row["youtube"] = daily_youtube.get(row["day"])
                    d = row["day"]
                    row["views"] = (views.get(d, 0) if first_view and d >= first_view else None)
                    if content is not None:
                        row["activity"] = {k["key"]: content["byDay"].get(d, {}).get(k["key"], 0) for k in content["kinds"]}
                        row["writers"] = content["writers"].get(d, 0)
                payload["recentErrors"] = [dict(r) for r in conn.execute("""
                    SELECT hour, area, status, events FROM error_buckets WHERE hour >= ?
                    ORDER BY hour DESC, area, status LIMIT 40
                """, (_utc_hour(now.astimezone(timezone.utc) - timedelta(hours=23)),))]
                payload["startedAt"] = started.isoformat()
            if content is not None:
                payload["activityKinds"] = content["kinds"]
                payload["writingHeatmap"] = [
                    {"weekday": w, "hour": h, "value": n} for (w, h), n in content["heatmap"].items()]
            health["metrics"] = "healthy"
        except (sqlite3.Error, OSError, ValueError):
            health["metrics"] = "unavailable"
        response = jsonify(payload)
        response.headers["Cache-Control"] = "private, no-store"
        return response
