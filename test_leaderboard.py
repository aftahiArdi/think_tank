"""Weekly word-count leaderboard: counts only, Monday to Sunday in Vancouver,
scoped to the caller's circle."""

from datetime import datetime, timedelta

import app as flask_app
from test_google_auth import cl as base_cl  # noqa: F401
from test_open_signup import as_, cl, signup, sql  # noqa: F401


def monday():
    today = datetime.now(flask_app.VANCOUVER_TZ).date()
    return today - timedelta(days=today.weekday())


def note(user_id, words, day):
    sql("INSERT INTO ideas (content, timestamp, user_id) VALUES (?, ?, ?)",
        (" ".join(["word"] * words), f"{day} 00:00:00", user_id))


def board(cl, user):
    r = cl.get("/leaderboard", headers=as_(user))
    assert r.status_code == 200
    return r.get_json()


def test_ranks_members_by_words_this_week_only(cl):
    note(1, 5, monday())
    note(2, 7, monday())
    note(2, 2, monday())
    note(1, 100, monday() - timedelta(days=1))   # last Sunday
    note(1, 100, monday() + timedelta(days=7))   # next week
    data = board(cl, "me")
    assert data["week_start"] == str(monday())
    assert [(e["rank"], e["username"], e["words"], e["notes"], e["is_me"]) for e in data["entries"]] == [
        (1, "other", 9, 2, False), (2, "me", 5, 1, True)]


def test_ties_share_a_rank_and_quiet_members_still_show(cl):
    assert [(e["rank"], e["words"]) for e in board(cl, "me")["entries"]] == [(1, 0), (1, 0)]


def test_never_returns_note_text(cl):
    sql("INSERT INTO ideas (content, timestamp, user_id) VALUES ('very private thing', ?, 2)", (f"{monday()} 09:00:00",))
    assert "private" not in cl.get("/leaderboard", headers=as_("me")).get_data(as_text=True)


def test_guests_and_members_never_see_each_other(cl):
    signup(cl)
    assert [e["username"] for e in board(cl, "stranger")["entries"]] == ["stranger"]
    assert "stranger" not in [e["username"] for e in board(cl, "me")["entries"]]


def test_a_guest_is_listed_to_other_guests_only_after_sharing(cl):
    signup(cl)
    signup(cl, "s-2", "two@gmail.com")
    assert [e["username"] for e in board(cl, "stranger")["entries"]] == ["stranger"]
    new = cl.post("/ideas", json={"content": "hello there"}, headers=as_("two")).get_json()["id"]
    cl.post(f"/feed/share/{new}", headers=as_("two"))
    assert [e["username"] for e in board(cl, "stranger")["entries"]] == ["two", "stranger"]


def test_blocked_accounts_are_left_out(cl):
    sql("INSERT INTO google_accounts (user_id, google_sub, email, created_account, linked_at, guest, blocked) "
        "VALUES (2, 'x', 'x@x.com', 0, 'now', 0, 1)")
    assert [e["username"] for e in board(cl, "me")["entries"]] == ["me"]


def test_signed_out_is_refused(cl):
    assert cl.get("/leaderboard").status_code == 401
