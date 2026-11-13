"""POST /ideas with a client_id is idempotent, and honours a sane captured_at.
Reuses the hand-built schema fixture from test_tags."""
from datetime import datetime, timedelta

import app as flask_app
from test_tags import client  # noqa: F401  (pytest fixture)

H = {"X-Think-Tank-User": "tester"}


def _post(client, **body):
    return client.post("/ideas", json=body, headers=H)


def _count(client):
    import sqlite3
    conn = sqlite3.connect(client._db_path)
    n = conn.execute("SELECT COUNT(*) FROM ideas").fetchone()[0]
    conn.close()
    return n


def test_same_client_id_is_stored_once(client):
    before = _count(client)
    first = _post(client, content="offline thought", client_id="abcdefgh-1")
    again = _post(client, content="offline thought", client_id="abcdefgh-1")
    assert first.status_code == 201
    assert again.status_code == 200
    assert again.get_json()["id"] == first.get_json()["id"]
    assert again.get_json()["duplicate"] is True
    assert _count(client) == before + 1


def test_without_client_id_every_post_is_a_new_idea(client):
    """The MCP gateway and scripts send no client_id; nothing changes for them."""
    before = _count(client)
    assert _post(client, content="same text").status_code == 201
    assert _post(client, content="same text").status_code == 201
    assert _count(client) == before + 2


def test_captured_at_is_kept_when_recent_and_ignored_otherwise():
    now = datetime.now(flask_app.VANCOUVER_TZ).replace(tzinfo=None)
    fmt = "%Y-%m-%d %H:%M:%S"
    two_hours_ago = (now - timedelta(hours=2)).strftime(fmt)
    assert flask_app._capture_timestamp(two_hours_ago) == two_hours_ago
    for bad in [(now + timedelta(days=1)).strftime(fmt),      # future
                (now - timedelta(days=400)).strftime(fmt),     # too old
                "not a date", None, 12345]:
        got = datetime.strptime(flask_app._capture_timestamp(bad), fmt)
        assert abs((got - now).total_seconds()) < 5
