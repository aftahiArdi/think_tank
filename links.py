"""Which notes contain links, and what kind.

One rule for the whole app, matching how the frontend underlines links
(URL_REGEX in frontend/components/ideas/idea-card.tsx): lowercase http:// or
https://, then anything up to whitespace, < > or ", without trailing
punctuation. "www.example.com" alone is not a link, because it isn't
underlined either. Used by Search's Links filter and the Library tab.
"""
import re
from urllib.parse import urlsplit

_URL = re.compile(r'https?://[^\s<>"]+[^\s<>".,;:!?)]')

_YOUTUBE_HOSTS = frozenset({'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'})
_SPOTIFY_HOSTS = frozenset({'open.spotify.com'})


def extract_links(text) -> list:
    """Distinct links in the order they appear, trailing punctuation trimmed."""
    out = []
    for url in _URL.findall(text or ''):
        if url not in out:
            out.append(url)
    return out


def has_link(text) -> bool:
    return _URL.search(text or '') is not None


def link_kind(url) -> 'str | None':
    """'youtube', 'spotify' or 'link' for one URL; None if it isn't one. Hosts
    are matched exactly, so notyoutube.com is just a 'link'."""
    if not url or not _URL.fullmatch(url):
        return None
    host = (urlsplit(url).hostname or '').lower()
    if host in _YOUTUBE_HOSTS:
        return 'youtube'
    if host in _SPOTIFY_HOSTS:
        return 'spotify'
    return 'link'


def link_sql(alias: str = 'i') -> str:
    """WHERE fragment for ideas whose content has a link. GLOB because it is
    case-sensitive like the rule above; '?' makes sure something follows the
    scheme. Takes no parameters."""
    if not alias.isidentifier():
        raise ValueError('bad table alias')
    c = f'{alias}.content'
    return f"({c} GLOB '*http://?*' OR {c} GLOB '*https://?*')"
