"""Open Google sign-up: strangers become guests, who can't see members' posts or
media, can't reach the shared legacy todo list, and are capped."""

import io
import sqlite3

import pytest

import app as flask_app
from test_google_auth import SERVER, cl as base_cl, ident, who  # noqa: F401


@pytest.fixture
def cl(base_cl, monkeypatch):  # noqa: F811
    monkeypatch.setenv("GOOGLE_SIGNUP", "open")
    monkeypatch.setattr(flask_app, "_guest_writes", {})
    monkeypatch.setattr(flask_app, "_guest_reserved", {})
    sql("INSERT INTO ideas (id, content, timestamp, user_id) VALUES (10, 'member secret', '2026-01-01 10:00:00', 1)")
    sql("INSERT INTO shared_feed (idea_id, user_id, shared_at) VALUES (10, 1, '2026-01-01 10:00:00')")
    sql("INSERT INTO idea_media (idea_id, filename, original_name, media_type, file_size, created_at) VALUES (10, 'me/10_a.jpg', 'a.jpg', 'image', 3, 'now')")
    sql("UPDATE users SET avatar_filename = 'me.jpg' WHERE id = 1")
    return base_cl


def sql(q, args=()):
    conn = sqlite3.connect("notes.db")
    rows = conn.execute(q, args).fetchall()
    conn.commit()
    conn.close()
    return rows


def signup(cl, sub="s-1", email="stranger@gmail.com"):
    return cl.post("/auth/google/login", json=ident(sub=sub, email=email), headers=SERVER)


def as_(user):
    return {"X-Think-Tank-User": user}


def test_stranger_gets_a_guest_account_and_invitee_a_member_one(cl):
    assert signup(cl).get_json() == {"username": "stranger", "created": True}
    signup(cl, "f", "friend@gmail.com")
    assert sql("SELECT u.username, g.guest FROM google_accounts g JOIN users u ON u.id = g.user_id ORDER BY u.id") == [("stranger", 1), ("friend", 0)]


def test_signup_closed_unless_switched_on(cl, monkeypatch):
    monkeypatch.setenv("GOOGLE_SIGNUP", "")
    assert signup(cl).status_code == 403


def test_total_and_daily_signup_caps(cl, monkeypatch):
    monkeypatch.setattr(flask_app, "GUESTS_PER_DAY", 1)
    assert signup(cl).status_code == 200
    assert signup(cl, "s-2", "two@gmail.com").status_code == 429
    monkeypatch.setattr(flask_app, "GUESTS_PER_DAY", 100)
    monkeypatch.setenv("GOOGLE_MAX_GUESTS", "1")
    assert signup(cl, "s-2", "two@gmail.com").status_code == 429
    assert signup(cl).status_code == 200  # existing guests still sign in


def test_guest_sees_nothing_members_shared(cl):
    signup(cl)
    g = as_("stranger")
    assert cl.get("/feed", headers=g).get_json()["posts"] == []
    assert cl.get("/feed/ideas/10", headers=g).status_code == 404
    assert cl.post("/feed/star/10", headers=g).status_code == 404
    assert cl.get("/uploads/me/10_a.jpg", headers=g).status_code == 404
    assert cl.get("/uploads/thumb/240/me/10_a.jpg", headers=g).status_code == 404
    assert cl.get("/uploads/avatars/me.jpg", headers=g).status_code == 404
    assert cl.get("/ideas/10", headers=g).status_code == 404


def test_members_still_share_with_each_other_but_not_see_guests(cl):
    assert len(cl.get("/feed", headers=as_("other")).get_json()["posts"]) == 1
    signup(cl)
    new = cl.post("/ideas", json={"content": "hello from a guest"}, headers=as_("stranger")).get_json()["id"]
    assert cl.post(f"/feed/share/{new}", headers=as_("stranger")).status_code == 201
    assert [p["idea_id"] for p in cl.get("/feed", headers=as_("other")).get_json()["posts"]] == [10]
    assert [p["idea_id"] for p in cl.get("/feed", headers=as_("stranger")).get_json()["posts"]] == [new]


@pytest.mark.parametrize("method,path", [("get", "/list_todos"), ("post", "/add_todo"), ("post", "/add_note"),
                                         ("post", "/complete_todo"), ("post", "/delete_todo")])
def test_guest_cannot_touch_legacy_shared_lists(cl, method, path):
    signup(cl)
    assert getattr(cl, method)(path, headers=as_("stranger"), **({"json": {"content": "x", "id": 1}} if method == "post" else {})).status_code == 404


def test_guest_limits(cl, monkeypatch):
    signup(cl)
    g = as_("stranger")
    assert cl.post("/ideas", json={"content": "x" * 300_000}, headers=g).status_code == 413
    assert cl.post("/ideas", json={"content": "x" * 300_000}, headers=as_("me")).status_code == 201
    idea = cl.post("/ideas", json={"content": "pic"}, headers=g).get_json()["id"]
    up = lambda n: cl.post("/upload", headers=g, content_type="multipart/form-data",
                           data={"idea_id": str(idea), "file": (io.BytesIO(b"x" * n), "a.jpg", "image/jpeg")})
    monkeypatch.setattr(flask_app, "GUEST_FILE_BYTES", 100_000)
    assert up(300_000).status_code == 413
    monkeypatch.setattr(flask_app, "GUEST_STORAGE_BYTES", 90_000)
    assert up(60_000).status_code == 201
    assert up(60_000).status_code == 413
    monkeypatch.setattr(flask_app, "GUEST_WRITES_PER_DAY", 0)
    assert cl.post("/ideas", json={"content": "again"}, headers=g).status_code == 429


def test_blocked_guest_is_shut_out(cl):
    signup(cl)
    sql("UPDATE google_accounts SET blocked = 1")
    assert cl.get("/ideas", headers=as_("stranger")).status_code == 403
    assert signup(cl).status_code == 403


def test_existing_user_can_reclaim_google_from_an_empty_guest_account(cl):
    signup(cl)
    assert cl.post("/auth/google/link", json=ident(sub="s-1", email="stranger@gmail.com"), headers=who("other")).status_code == 200
    assert signup(cl).get_json() == {"username": "other", "created": False}
    assert sql("SELECT 1 FROM users WHERE username = 'stranger'") == []


def test_guest_account_with_notes_is_not_removed_by_linking(cl):
    signup(cl)
    cl.post("/ideas", json={"content": "mine"}, headers=as_("stranger"))
    assert cl.post("/auth/google/link", json=ident(sub="s-1", email="stranger@gmail.com"), headers=who("other")).status_code == 409
