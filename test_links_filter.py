"""Search's Links filter: notes that contain a link, on their own or combined
with words and tags, newest first and pageable."""
import sqlite3

from test_search import client, ids_of, seed  # noqa: F401

ROWS = [
    ("recipe https://cooking.example/pasta", "2026-03-01 10:00:00"),   # 1
    ("pasta night, no link", "2026-03-02 10:00:00"),                    # 2
    ("song https://music.youtube.com/watch?v=x", "2026-03-03 10:00:00"),  # 3
    ("www.alsoalink.com pasta", "2026-03-04 10:00:00"),                 # 4 (bare domains count)
    ("pasta place http://pasta.example", "2026-03-05 10:00:00"),       # 5
]


def test_links_alone_lists_notes_with_links_newest_first(client):
    seed(client, ROWS)
    assert ids_of(client.get("/ideas?links=1")) == [5, 4, 3, 1]


def test_links_combine_with_words(client):
    seed(client, ROWS)
    assert sorted(ids_of(client.get("/ideas/search?q=pasta&links=1"))) == [1, 4, 5]
    res = client.get("/ideas/search?q=pasta&links=1").get_json()
    assert res["total"] == 3


def test_links_combine_with_a_tag(client):
    seed(client, ROWS)
    conn = sqlite3.connect(client._db_path)
    conn.execute("INSERT INTO tags (id, user_id, name) VALUES (9, 1, 'food')")
    conn.executemany("INSERT INTO idea_tags (idea_id, tag_id) VALUES (?, 9)", [(1,), (2,)])
    conn.commit()
    conn.close()
    assert ids_of(client.get("/ideas?links=1&tag_id=9")) == [1]


def test_links_page_past_the_first_fifty(client):
    seed(client, [(f"link {n} https://e.example/{n}", f"2026-04-01 10:{n // 60:02d}:{n % 60:02d}") for n in range(120)])
    first = client.get("/ideas?links=1&limit=50").get_json()["ideas"]
    second = client.get(f"/ideas?links=1&limit=50&before={first[-1]['timestamp']}").get_json()["ideas"]
    third = client.get(f"/ideas?links=1&limit=50&before={second[-1]['timestamp']}").get_json()["ideas"]
    ids = [i["id"] for i in first + second + third]
    assert len(ids) == 120 and len(set(ids)) == 120


def test_without_links_nothing_changes(client):
    seed(client, ROWS)
    assert len(ids_of(client.get("/ideas"))) == 5
    assert sorted(ids_of(client.get("/ideas/search?q=pasta"))) == [1, 2, 4, 5]


def test_links_only_shows_the_callers_notes(client):
    seed(client, [("theirs https://x.example", "2026-03-01 10:00:00")], user_id=2)
    assert ids_of(client.get("/ideas?links=1")) == []
