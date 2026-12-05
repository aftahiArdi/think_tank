"""What counts as a link: the same rule the app uses to underline one."""
import sqlite3

import pytest

import links


@pytest.mark.parametrize("text,urls", [
    ("see https://example.com/a?b=1.", ["https://example.com/a?b=1"]),
    ("(https://example.com/x), and http://foo.org/bar!", ["https://example.com/x", "http://foo.org/bar"]),
    ("https://a.com https://a.com https://b.com", ["https://a.com", "https://b.com"]),
    ('<a href="https://q.com/z">', ["https://q.com/z"]),
    ("www.example.com and example.com", []),
    ("HTTPS://SHOUTY.COM", []),  # the app doesn't underline these either
    ("https://", []),
    ("", []),
    (None, []),
])
def test_extract_links(text, urls):
    assert links.extract_links(text) == urls
    assert links.has_link(text) == bool(urls)


@pytest.mark.parametrize("url,kind", [
    ("https://www.youtube.com/watch?v=dQw4w9WgXcQ", "youtube"),
    ("https://youtu.be/dQw4w9WgXcQ", "youtube"),
    ("https://music.youtube.com/watch?v=x", "youtube"),
    ("https://m.youtube.com/watch?v=x", "youtube"),
    ("https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT", "spotify"),
    ("https://notyoutube.com/watch?v=x", "link"),
    ("https://youtube.com.evil.com/x", "link"),
    ("https://evil.com/?u=https://youtu.be/x", "link"),
    ("https://spotify.com.evil.com/", "link"),
    ("https://example.com", "link"),
    ("not a url", None),
    ("", None),
])
def test_link_kind(url, kind):
    assert links.link_kind(url) == kind


def test_sql_matches_the_same_notes_as_python():
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE ideas (id INTEGER PRIMARY KEY, content TEXT)")
    texts = ["see https://x.com", "plain", "www.x.com", "HTTPS://X.COM", "a http://y.org b", None, ""]
    conn.executemany("INSERT INTO ideas (content) VALUES (?)", [(t,) for t in texts])
    got = [r[0] for r in conn.execute(f"SELECT content FROM ideas i WHERE {links.link_sql('i')} ORDER BY id")]
    assert got == [t for t in texts if links.has_link(t)]
