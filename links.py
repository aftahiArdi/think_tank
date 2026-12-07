"""Which notes contain links, and what kind.

The same rule as the app (frontend/lib/links.ts); both are tested against
frontend/verify/link-cases.json. A link is either
  - anything starting with http:// or https:// (any case), or
  - a bare domain such as psychonautwiki.org, www.example.com or
    sub.domain.co.uk/path, which is opened as https://. Its last part must be a
    known ending (TLDS), so README.md, app.py or "1.2.3" are not links. Endings
    that are also short English words ("do.it", "done.It") count only with www.
    or a path. An email address is not a link.
Trailing punctuation is left out, and a closing bracket only stays if the link
opened one. Used by Search's Links filter, the Library tab and playlists. In SQL,
link_sql() calls tt_has_link(), which register() adds to a connection.
"""
import re
from urllib.parse import urlsplit

TLDS = (
    'com', 'org', 'net', 'edu', 'gov', 'mil', 'int', 'io', 'co', 'ai', 'app', 'dev', 'info', 'xyz', 'biz', 'pro',
    'ca', 'uk', 'us', 'de', 'fr', 'jp', 'au', 'nz', 'tv', 'fm', 'gg', 'ly', 'cc', 'ru', 'ch', 'nl', 'se', 'fi',
    'es', 'eu', 'pl', 'br', 'mx', 'ie', 'dk', 'kr', 'cn', 'tw', 'hk', 'sg', 'in', 'it', 'be', 'at', 'no', 'me',
    'so', 'to', 'is', 'my', 'im', 'sh', 'gl', 'wiki', 'blog', 'shop', 'store', 'site', 'online', 'tech', 'news',
    'art', 'page', 'link', 'live', 'life', 'world', 'space', 'studio', 'design', 'music', 'social', 'club',
    'games', 'media', 'network', 'email', 'cloud', 'website', 'zone', 'today', 'fyi', 'lol', 'wtf',
)
# Endings that are also everyday short words: need www. or a path.
_WORDLIKE = frozenset({'in', 'it', 'be', 'at', 'no', 'me', 'so', 'to', 'is', 'my', 'im', 'us', 'co', 'sh'})

_SCHEME = re.compile(r'https?://[^\s<>"]+', re.I)
_BARE = re.compile(
    r'(?<![\w@./:-])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(' + '|'.join(TLDS) +
    r'))(?![\w@-])((?::\d{2,5})?(?:[/?#][^\s<>"]*)?)',
    re.I,
)
_HAS_HOST = re.compile(r'https?://[^/?#\s]*[a-z0-9]', re.I)

_YOUTUBE_HOSTS = frozenset({'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'})
_SPOTIFY_HOSTS = frozenset({'open.spotify.com'})


def _trim(s):
    """Drop trailing punctuation, and closing brackets the link didn't open."""
    while s:
        last = s[-1]
        if last in '.,;:!?\'"':
            s = s[:-1]
        elif last == ')' and s.count('(') < s.count(')'):
            s = s[:-1]
        elif last == ']' and s.count('[') < s.count(']'):
            s = s[:-1]
        else:
            break
    return s


def find_links(text):
    """[(start, end, written, href)] in order of appearance."""
    text = text or ''
    found = []
    for m in _SCHEME.finditer(text):
        t = _trim(m.group(0))
        if _HAS_HOST.match(t):
            found.append((m.start(), m.start() + len(t), t, t))
    for m in _BARE.finditer(text):
        if any(s <= m.start() < e for s, e, _, _ in found):
            continue
        host, tld, rest = m.group(1), m.group(2), m.group(3)
        if tld != tld.lower() and not rest:  # a typo such as "done.It"
            continue
        if tld.lower() in _WORDLIKE and not rest and not host.lower().startswith('www.'):
            continue
        t = _trim(host + rest)
        found.append((m.start(), m.start() + len(t), t, 'https://' + t))
    return sorted(found)


def extract_links(text) -> list:
    """Distinct links to open, in the order they appear."""
    out = []
    for _, _, _, href in find_links(text):
        if href not in out:
            out.append(href)
    return out


def has_link(text) -> bool:
    return bool(find_links(text))


def link_kind(url) -> 'str | None':
    """'youtube', 'spotify' or 'link' for one URL (as extract_links returns it);
    None if it isn't one. Hosts are matched exactly, so notyoutube.com is just a
    'link'."""
    if not url or extract_links(url) != [url]:
        return None
    host = (urlsplit(url).hostname or '').lower()
    if host in _YOUTUBE_HOSTS:
        return 'youtube'
    if host in _SPOTIFY_HOSTS:
        return 'spotify'
    return 'link'


def register(conn):
    """Add tt_has_link(text) to a SQLite connection, for link_sql()."""
    conn.create_function('tt_has_link', 1, lambda t: 1 if has_link(t) else 0, deterministic=True)
    return conn


def link_sql(alias: str = 'i') -> str:
    """WHERE fragment for ideas whose content has a link. Needs register() on
    the connection (get_conn does it). Takes no parameters."""
    if not alias.isidentifier():
        raise ValueError('bad table alias')
    return f"tt_has_link({alias}.content)"
