"""Google sign-in: linking existing accounts, invited sign-ups, and refusals.
Uses a fresh schema in a temp dir, so the real notes.db is never touched."""

import sqlite3

import pytest

import app as flask_app

SERVER = {"X-Auth-Server": "1"}  # only the Next.js auth routes send this


@pytest.fixture
def cl(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    flask_app.init_db()
    conn = sqlite3.connect("notes.db")
    conn.execute("INSERT INTO users (id, username, password_hash, created_at) VALUES (1,'me','x','now'), (2,'other','x','now')")
    conn.commit()
    conn.close()
    monkeypatch.setattr(flask_app, "_user_id_cache", {})
    monkeypatch.setenv("GOOGLE_ALLOWED_EMAILS", "Friend@gmail.com, second.person@gmail.com")
    with flask_app.app.test_client() as c:
        yield c


def who(user):
    return {**SERVER, "X-Think-Tank-User": user}


def ident(sub="g-1", email="me@gmail.com", verified=True):
    return {"sub": sub, "email": email, "email_verified": verified}


def users():
    conn = sqlite3.connect("notes.db")
    rows = [r[0] for r in conn.execute("SELECT username FROM users ORDER BY id")]
    conn.close()
    return rows


def test_unknown_uninvited_google_account_is_refused(cl):
    r = cl.post("/auth/google/login", json=ident(email="stranger@gmail.com"), headers=SERVER)
    assert r.status_code == 403
    assert users() == ["me", "other"]


def test_empty_invite_list_lets_nobody_new_in(cl, monkeypatch):
    monkeypatch.setenv("GOOGLE_ALLOWED_EMAILS", "")
    assert cl.post("/auth/google/login", json=ident(email="friend@gmail.com"), headers=SERVER).status_code == 403


def test_linked_account_signs_into_existing_user(cl):
    assert cl.post("/auth/google/link", json=ident(), headers=who("me")).status_code == 200
    r = cl.post("/auth/google/login", json=ident(), headers=SERVER)
    assert r.get_json() == {"username": "me", "created": False}
    assert cl.get("/auth/google/status", headers=who("me")).get_json() == {"email": "me@gmail.com", "can_unlink": True}


def test_matching_email_never_takes_over_an_account(cl):
    cl.post("/auth/google/link", json=ident(), headers=who("me"))
    # Same address, different Google identity: not the linked account.
    assert cl.post("/auth/google/login", json=ident(sub="g-2"), headers=SERVER).status_code == 403


def test_google_account_cannot_be_linked_twice(cl):
    cl.post("/auth/google/link", json=ident(), headers=who("me"))
    assert cl.post("/auth/google/link", json=ident(), headers=who("other")).status_code == 409


def test_relinking_replaces_and_unlink_removes(cl):
    cl.post("/auth/google/link", json=ident(), headers=who("me"))
    cl.post("/auth/google/link", json=ident(sub="g-9", email="new@gmail.com"), headers=who("me"))
    assert cl.post("/auth/google/login", json=ident(), headers=SERVER).status_code == 403
    assert cl.delete("/auth/google/link", headers=who("me")).status_code == 200
    assert cl.get("/auth/google/status", headers=who("me")).get_json()["email"] is None


def test_invited_email_creates_one_account_with_categories(cl):
    body = ident(sub="g-f", email="friend@gmail.com")
    first = cl.post("/auth/google/login", json=body, headers=SERVER)
    assert first.get_json() == {"username": "friend", "created": True}
    again = cl.post("/auth/google/login", json=body, headers=SERVER)
    assert again.get_json() == {"username": "friend", "created": False}
    assert users() == ["me", "other", "friend"]
    conn = sqlite3.connect("notes.db")
    assert conn.execute("SELECT COUNT(*) FROM categories WHERE user_id = 3").fetchone()[0] == 7
    conn.close()
    # Their only way in, so it can't be removed.
    assert cl.delete("/auth/google/link", headers=who("friend")).status_code == 400
    # A password attempt on a Google-made account fails cleanly.
    assert cl.post("/auth/login", json={"username": "friend", "password": "guess"}, headers=SERVER).status_code == 401


def test_new_username_is_sanitised_and_unique(cl, monkeypatch):
    monkeypatch.setenv("GOOGLE_ALLOWED_EMAILS", "me@else.com,second.person@gmail.com")
    a = cl.post("/auth/google/login", json=ident(sub="a", email="me@else.com"), headers=SERVER)
    b = cl.post("/auth/google/login", json=ident(sub="b", email="second.person@gmail.com"), headers=SERVER)
    assert a.get_json()["username"] == "me2"
    assert b.get_json()["username"] == "secondperson"


def test_unverified_email_is_refused(cl):
    body = ident(email="friend@gmail.com", verified=False)
    assert cl.post("/auth/google/login", json=body, headers=SERVER).status_code == 403
    assert cl.post("/auth/google/link", json=body, headers=who("me")).status_code == 403


def test_browser_proxy_cannot_reach_google_endpoints(cl):
    # The /api/flask proxy sends the internal key and user, but never X-Auth-Server,
    # so a signed-in user can't hand Flask a made-up Google identity.
    h = {"X-Think-Tank-User": "me"}
    assert cl.post("/auth/google/login", json=ident(email="friend@gmail.com"), headers=h).status_code == 404
    assert cl.post("/auth/google/link", json=ident(), headers=h).status_code == 404
    assert users() == ["me", "other"]
