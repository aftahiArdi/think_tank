"""Every feed route names each attachment's file: the app titles songs and
documents from it, and a missing one blanked the whole Feed tab."""
from test_library import H, cl, media, note, sql  # noqa: F401 (cl is a fixture)


def test_feed_routes_include_filenames(cl):
    n = note('shared song')
    media(n, 'song.m4a')
    sql("INSERT INTO shared_feed (idea_id, user_id, shared_at) VALUES (?, 1, '2026-12-01 10:00:00')", (n,))
    sql("INSERT INTO feed_stars (idea_id, user_id, starred_at) VALUES (?, 1, '2026-12-01 10:00:00')", (n,))
    for path, pick in (('/feed', lambda j: j['posts'][0]), ('/feed/starred', lambda j: j['posts'][0]),
                       (f'/feed/ideas/{n}', lambda j: j)):
        res = cl.get(path, headers=H)
        assert res.status_code == 200, (path, res.get_json())
        assert [m['filename'] for m in pick(res.get_json())['media']] == [f'me/{n}_song.m4a'], path
