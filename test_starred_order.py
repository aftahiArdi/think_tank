"""Starred lists newest star first: own notes record when they were starred, and
feed posts carry feed_stars.starred_at, so the app can merge the two lists."""
from test_library import H, cl, note, sql  # noqa: F401 (cl is a fixture)


def star(cl, idea, on=True):
    res = cl.patch(f'/ideas/{idea}/star', json={'starred': on}, headers=H)
    assert res.status_code == 200, res.get_json()
    return res.get_json()


def starred(cl):
    res = cl.get('/ideas/starred', headers=H)
    assert res.status_code == 200
    return res.get_json()['ideas']


def test_star_records_time_and_orders_by_it(cl):
    old = note('old note', '2026-01-01 10:00:00')
    new = note('new note', '2026-12-01 10:00:00')
    sql("UPDATE ideas SET starred = 1, starred_at = '2026-12-02 09:00:00' WHERE id = ?", (new,))
    body = star(cl, old)  # starred now, after `new` was
    assert body['starred_at'] > '2026-12-02 09:00:00'
    assert [i['id'] for i in starred(cl)] == [old, new]


def test_restarring_keeps_time_and_unstar_clears_it(cl):
    n = note('x')
    first = star(cl, n)['starred_at']
    sql("UPDATE ideas SET starred_at = '2026-01-01 00:00:00' WHERE id = ?", (n,))
    assert star(cl, n)['starred_at'] == '2026-01-01 00:00:00'
    assert first and star(cl, n, on=False)['starred_at'] is None
    assert starred(cl) == []


def test_older_stars_fall_back_to_note_time(cl):
    a = note('a', '2026-03-01 10:00:00')
    b = note('b', '2026-05-01 10:00:00')
    sql('UPDATE ideas SET starred = 1 WHERE id IN (?, ?)', (a, b))
    items = starred(cl)
    assert [i['id'] for i in items] == [b, a]
    assert items[0]['starred_at'] is None


def test_starred_feed_posts_carry_star_time(cl):
    n = note('theirs', user=2)
    sql("INSERT INTO shared_feed (idea_id, user_id, shared_at) VALUES (?, 2, '2026-12-01 10:00:00')", (n,))
    sql("INSERT INTO feed_stars (idea_id, user_id, starred_at) VALUES (?, 1, '2026-12-08 23:04:16')", (n,))
    posts = cl.get('/feed/starred', headers=H).get_json()['posts']
    assert posts[0]['starred_at'] == '2026-12-08 23:04:16'
