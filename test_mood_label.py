import pytest
import json
import sqlite3
import sys
import os

sys.path.insert(0, os.path.dirname(__file__))

import app as flask_app

@pytest.fixture
def client(tmp_path, monkeypatch):
    db_path = str(tmp_path / "test.db")

    # Create minimal schema directly so we don't touch notes.db
    conn = sqlite3.connect(db_path)
    conn.execute("""CREATE TABLE moods (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        mood_value INTEGER NOT NULL,
        timestamp DATETIME NOT NULL,
        user_id INTEGER NOT NULL DEFAULT 1,
        label TEXT,
        cause TEXT,
        idea_id INTEGER
    )""")
    conn.commit()
    conn.close()

    def make_conn():
        c = sqlite3.connect(db_path)
        c.row_factory = sqlite3.Row
        flask_app._links.register(c)  # as get_conn does
        return c

    monkeypatch.setattr(flask_app, "get_conn", make_conn)
    flask_app.app.config["TESTING"] = True
    monkeypatch.setattr(flask_app, "get_user_id", lambda: 1)
    with flask_app.app.test_client() as c:
        yield c

def test_create_mood_stores_label(client):
    res = client.post(
        "/moods",
        data=json.dumps({"mood_value": 6, "label": "Grateful"}),
        content_type="application/json",
    )
    assert res.status_code == 201
    data = res.get_json()
    assert data["label"] == "Grateful"
    assert data["mood_value"] == 6

def test_create_mood_without_label(client):
    res = client.post(
        "/moods",
        data=json.dumps({"mood_value": 4}),
        content_type="application/json",
    )
    assert res.status_code == 201
    assert res.get_json()["label"] is None
