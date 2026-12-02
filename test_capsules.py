"""Time capsules and ntfy notification settings. Own schema, never touches notes.db."""

import sqlite3
from datetime import datetime, timedelta

import pytest

import app as flask_app
from test_reflection import client, seed, days_ago  # noqa: F401  (fixture + helpers)

CAPSULE_SCHEMA = [
    """CREATE TABLE IF NOT EXISTS capsules (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL,
       content TEXT NOT NULL, prompt TEXT, created_at TEXT NOT NULL, unlock_on TEXT NOT NULL,
       idea_id INTEGER, seen INTEGER NOT NULL DEFAULT 0, notified INTEGER NOT NULL DEFAULT 0)""",
    """CREATE TABLE IF NOT EXISTS notify_settings (user_id INTEGER PRIMARY KEY, topic TEXT,
       remind INTEGER NOT NULL DEFAULT 1, last_reminded TEXT, remind_hour INTEGER)""",
]


@pytest.fixture
def cl(client):  # noqa: F811
    conn = sqlite3.connect(client._db_path)
    for sql in CAPSULE_SCHEMA:
        conn.execute(sql)
    conn.commit()
    conn.close()
    return client


def today(offset=0):
    return (datetime.now(flask_app.VANCOUVER_TZ).date() + timedelta(days=offset)).isoformat()


def make_due(cl, cid):
    conn = sqlite3.connect(cl._db_path)
    conn.execute("UPDATE capsules SET unlock_on = ?, created_at = ? WHERE id = ?", (today(), days_ago(90), cid))
    conn.commit()
    conn.close()


def test_create_validates_date_and_text(cl):
    assert cl.post("/capsules", json={"content": "hi", "unlock_on": today()}).status_code == 400
    assert cl.post("/capsules", json={"content": "hi", "unlock_on": today(4000)}).status_code == 400
    assert cl.post("/capsules", json={"content": "  ", "unlock_on": today(30)}).status_code == 400
    assert cl.post("/capsules", json={"content": "hi", "unlock_on": "soon"}).status_code == 400
    r = cl.post("/capsules", json={"content": "dear future me", "unlock_on": today(30)})
    assert r.status_code == 201 and r.get_json()["unlock_on"] == today(30)


def test_sealed_capsule_is_hidden_everywhere(cl):
    cl.post("/capsules", json={"content": "secret future words", "unlock_on": today(30)})
    listing = cl.get("/capsules").get_json()
    assert len(listing["sealed"]) == 1 and "content" not in listing["sealed"][0]
    assert listing["opened"] == []
    assert all("secret" not in (i["content"] or "") for i in cl.get("/ideas").get_json()["ideas"])


def test_due_capsule_opens_once_as_a_dated_note(cl):
    cid = cl.post("/capsules", json={"content": "hello from the past", "unlock_on": today(30),
                                     "prompt": "What do you hope for?"}).get_json()["id"]
    make_due(cl, cid)
    first = cl.get("/capsules").get_json()
    cl.get("/capsules")  # a second open must not duplicate
    assert first["sealed"] == [] and len(first["opened"]) == 1
    conn = sqlite3.connect(cl._db_path)
    rows = conn.execute("SELECT content, timestamp, prompt FROM ideas WHERE content = 'hello from the past'").fetchall()
    conn.close()
    assert len(rows) == 1
    assert rows[0][1] == days_ago(90)  # dated when it was written
    assert rows[0][2].startswith("📬 Time capsule, sealed") and "What do you hope for?" in rows[0][2]


def test_rewind_leads_with_unread_capsule_until_seen(cl):
    seed(cl, [(f"old {i}", days_ago(40 + i)) for i in range(10)])
    cid = cl.post("/capsules", json={"content": "capsule body", "unlock_on": today(5)}).get_json()["id"]
    make_due(cl, cid)
    items = cl.get("/ideas/rewind?first=1").get_json()["items"]
    assert items[0]["capsule_id"] == cid and items[0]["reason"].startswith("Time capsule")
    assert sum(1 for i in items if i["idea"]["content"] == "capsule body") == 1
    assert cl.post(f"/capsules/{cid}/seen").status_code == 200
    items = cl.get("/ideas/rewind?first=1").get_json()["items"]
    assert all(i.get("capsule_id") != cid for i in items)
    assert cl.get("/capsules").get_json()["opened"] == []


def test_notify_settings(cl):
    assert cl.get("/notify/settings").get_json()["topic"] is None
    t = cl.post("/notify/settings", json={"generate": True}).get_json()["topic"]
    assert t.startswith("tt-") and len(t) >= 20
    assert cl.post("/notify/settings", json={"topic": "bad topic!"}).status_code == 400
    r = cl.post("/notify/settings", json={"remind": False}).get_json()
    assert r["topic"] == t and r["remind"] is False
    assert cl.post("/notify/settings", json={"topic": None}).get_json()["topic"] is None


def test_notify_remind_hour(cl):
    assert cl.get("/notify/settings").get_json()["remind_hour"] is None
    cl.post("/notify/settings", json={"generate": True})
    assert cl.post("/notify/settings", json={"remind_hour": 12}).get_json()["remind_hour"] == 12
    assert cl.post("/notify/settings", json={"remind": False}).get_json()["remind_hour"] == 12  # kept
    assert cl.post("/notify/settings", json={"remind_hour": 24}).status_code == 400
    assert cl.post("/notify/settings", json={"remind_hour": "12"}).status_code == 400
    assert cl.post("/notify/settings", json={"remind_hour": None}).get_json()["remind_hour"] is None


def test_reminder_uses_fixed_hour(cl, monkeypatch):
    import notify
    sent = []
    monkeypatch.setattr(notify, "ntfy_send", lambda topic, title, msg, **kw: sent.append(msg) or True)
    cl.post("/notify/settings", json={"generate": True})
    cl.post("/notify/settings", json={"remind_hour": 12})
    base = datetime.now(flask_app.VANCOUVER_TZ).replace(tzinfo=None, minute=5)
    conn = flask_app.get_conn()
    notify.reminders(conn, base.replace(hour=17))
    assert sent == []
    notify.reminders(conn, base.replace(hour=12))
    conn.close()
    assert len(sent) == 1


def test_notifier_sends_once_per_opened_capsule(cl, monkeypatch):
    import notify
    sent = []
    monkeypatch.setattr(notify, "ntfy_send", lambda topic, title, msg, **kw: sent.append((topic, title, msg)) or True)
    cl.post("/notify/settings", json={"generate": True})
    cid = cl.post("/capsules", json={"content": "never in a notification", "unlock_on": today(9)}).get_json()["id"]
    make_due(cl, cid)
    conn = flask_app.get_conn()
    notify.capsules(conn)
    notify.capsules(conn)
    conn.close()
    assert len(sent) == 1 and "never in a notification" not in sent[0][2]


def test_reminder_only_when_nothing_written(cl, monkeypatch):
    import notify
    sent = []
    monkeypatch.setattr(notify, "ntfy_send", lambda topic, title, msg, **kw: sent.append(msg) or True)
    cl.post("/notify/settings", json={"generate": True})
    now = datetime.now(flask_app.VANCOUVER_TZ).replace(tzinfo=None, hour=17)
    conn = flask_app.get_conn()
    notify.reminders(conn, now)
    notify.reminders(conn, now)  # once a day
    assert len(sent) == 1
    conn.execute("UPDATE notify_settings SET last_reminded = NULL")
    conn.commit()
    seed(cl, [("wrote today", now.strftime("%Y-%m-%d 09:00:00"))])
    notify.reminders(conn, now.replace(hour=9))  # usual hour is now 9; already wrote
    conn.close()
    assert len(sent) == 1
