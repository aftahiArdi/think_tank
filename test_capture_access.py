"""Regression coverage for scoped captures and private media responses."""
from contextlib import closing
from io import BytesIO

from PIL import Image
import pytest

import app
import capture_credentials


@pytest.fixture
def capture(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(app.app, "root_path", str(tmp_path))
    monkeypatch.setattr(app, "DB_PATH", str(tmp_path / "notes.db"))
    app.init_db()
    with closing(app.get_conn()) as conn, conn:
        conn.executemany(
            "INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, 'unused', '2026-01-01')",
            [(1, "owner"), (2, "collector")],
        )
        credential_id, token = capture_credentials.issue(conn, "collector", "Test Shortcut")
    return app.app.test_client(), credential_id, {
        "X-Internal-Key": "",
        "Authorization": f"Bearer {token}",
    }


@pytest.mark.parametrize("method,path", [
    ("POST", "/ideas"),
    ("POST", "/upload"),
    ("POST", "/add_note"),
    ("GET", "/list_todos"),
    ("POST", "/complete_todo"),
    ("POST", "/delete_todo"),
    ("POST", "/add_todo"),
])
def test_direct_routes_require_credentials(capture, method, path):
    client, _, _ = capture
    assert client.open(path, method=method, headers={"X-Internal-Key": ""}).status_code == 401


def test_capture_credentials_allow_own_writes_and_are_revocable(capture):
    client, credential_id, headers = capture
    for path in ("/add_note", "/ideas"):
        res = client.post(path, json={"content": "Shortcuts note"}, headers=headers)
        assert res.status_code == 201
        with closing(app.get_conn()) as conn:
            assert conn.execute(
                "SELECT user_id FROM ideas WHERE id = ?", (res.get_json()["id"],)
            ).fetchone()[0] == 2

    assert client.get("/ideas", headers=headers).status_code == 401
    assert client.get("/list_todos", headers=headers).status_code == 401
    assert client.get("/list_todos", headers={"X-Think-Tank-User": "collector"}).status_code == 404
    assert client.get("/list_todos").status_code == 200

    with closing(app.get_conn()) as conn, conn:
        conn.execute("DELETE FROM capture_credentials WHERE id = ?", (credential_id,))
    assert client.post("/ideas", json={"content": "after revocation"}, headers=headers).status_code == 401


def test_capture_credential_respects_guest_limits_and_blocks(capture):
    client, _, headers = capture
    with closing(app.get_conn()) as conn, conn:
        conn.execute(
            "INSERT INTO google_accounts (user_id, google_sub, email, linked_at, guest) "
            "VALUES (2, 'google-id', 'example@example.invalid', '2026-01-01', 1)"
        )
    assert client.post("/ideas", json={"content": "x" * app.GUEST_BODY_BYTES}, headers=headers).status_code == 413
    with closing(app.get_conn()) as conn, conn:
        conn.execute("UPDATE google_accounts SET blocked = 1 WHERE user_id = 2")
    assert client.post("/ideas", json={"content": "blocked"}, headers=headers).status_code == 403


def test_private_uploads_and_thumbnails_require_current_access(capture, monkeypatch):
    client, _, capture_headers = capture
    monkeypatch.setattr(app, "warm_thumbs", lambda _filename: None)
    collector = {"X-Think-Tank-User": "collector"}
    owner = {"X-Think-Tank-User": "owner"}
    note = client.post("/ideas", json={"content": "Photo note"}, headers=capture_headers)
    photo = BytesIO()
    Image.new("RGB", (24, 24)).save(photo, "PNG")
    photo.seek(0)
    upload = client.post(
        "/upload",
        data={"idea_id": str(note.get_json()["id"]), "file": (photo, "photo.png")},
        headers=capture_headers,
    )
    assert upload.status_code == 201
    filename = upload.get_json()["filename"]
    for path in (f"/uploads/{filename}", f"/uploads/thumb/240/{filename}?v=2"):
        allowed = client.get(path, headers=collector)
        denied = client.get(path, headers=owner)
        assert allowed.status_code == 200
        assert denied.status_code == 404
        assert allowed.headers["Cache-Control"] == denied.headers["Cache-Control"] == "private, no-store"
