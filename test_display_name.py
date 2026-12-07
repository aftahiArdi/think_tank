"""Display names: shown on the feed and leaderboard, changeable once every 30 days,
never another person's username or display name. The username never changes."""

from test_google_auth import cl as base_cl  # noqa: F401
from test_open_signup import as_, cl, sql  # noqa: F401


def put(cl, user, name):
    return cl.put("/profile/display_name", json={"display_name": name}, headers=as_(user))


def test_profile_defaults_to_the_username(cl):
    p = cl.get("/profile", headers=as_("me")).get_json()
    assert (p["username"], p["display_name"], p["display_name_next_change"]) == ("me", "me", None)


def test_set_name_shows_on_leaderboard_and_feed(cl):
    r = put(cl, "me", "  Ardi \n the   Great​ ")
    assert r.status_code == 200 and r.get_json()["display_name"] == "Ardi the Great"
    entries = cl.get("/leaderboard", headers=as_("other")).get_json()["entries"]
    assert {e["username"]: e["display_name"] for e in entries}["me"] == "Ardi the Great"
    sql("INSERT INTO ideas (id, content, timestamp, user_id) VALUES (900, 'hi', '2026-12-01 10:00:00', 1)")
    sql("INSERT INTO shared_feed (idea_id, user_id, shared_at) VALUES (900, 1, '2026-12-01 10:00:00')")
    post = cl.get("/feed", headers=as_("other")).get_json()
    posts = post["posts"] if isinstance(post, dict) else post
    assert posts[0]["author"] == {**posts[0]["author"], "username": "me", "display_name": "Ardi the Great"}
    # Signing in is unchanged.
    assert cl.get("/profile", headers=as_("me")).get_json()["username"] == "me"


def test_once_every_30_days(cl):
    assert put(cl, "me", "First").status_code == 200
    r = put(cl, "me", "Second")
    assert r.status_code == 429 and r.get_json()["display_name_next_change"]
    assert put(cl, "me", "First").status_code == 200  # saving the same name is not a change
    sql("UPDATE users SET display_name_changed_at = '2020-01-01T00:00:00+00:00' WHERE id = 1")
    assert put(cl, "me", "Second").status_code == 200


def test_cannot_take_someone_elses_name(cl):
    assert put(cl, "me", "Other").status_code == 409          # their username, any case
    assert put(cl, "other", "Shared Name").status_code == 200
    assert put(cl, "me", "shared name").status_code == 409    # their display name


def test_empty_goes_back_to_the_username_and_length_is_capped(cl):
    assert put(cl, "me", "x" * 31).status_code == 400
    assert put(cl, "me", "Nick").status_code == 200
    sql("UPDATE users SET display_name_changed_at = NULL WHERE id = 1")
    assert put(cl, "me", "").get_json()["display_name"] == "me"
