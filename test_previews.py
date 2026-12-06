"""Server-side link previews (previews.py): parsing, the private-address guard,
and caching. No test touches the network: fetching is replaced."""
import pytest

import previews
from conftest import flask_app
from test_library import H, cl, sql  # noqa: F401 (cl is a fixture)


def test_parses_open_graph_tags():
    page = '''<html><head><title>fallback</title>
      <meta property="og:title" content="Album &amp; Friends">
      <meta content="Playlist · 3 items" property="og:description">
      <meta property="og:image" content="https://i.scdn.co/image/abc"></head></html>'''
    assert previews.parse_meta(page) == {'title': 'Album & Friends', 'description': 'Playlist · 3 items',
                                         'image': 'https://i.scdn.co/image/abc'}


def test_falls_back_to_title_tag():
    assert previews.parse_meta('<title> Just a page </title>')['title'] == 'Just a page'


def test_youtube_music_playlists_are_read_from_youtube():
    assert previews.fetch_url('https://music.youtube.com/playlist?list=PL1') == 'https://www.youtube.com/playlist?list=PL1'
    assert previews.fetch_url('https://open.spotify.com/playlist/x') == 'https://open.spotify.com/playlist/x'


@pytest.mark.parametrize('url', ['http://127.0.0.1/', 'http://localhost/', 'http://192.168.0.104/',
                                 'http://10.0.0.1/', 'http://100.124.163.12/', 'http://169.254.169.254/',
                                 'http://[::1]/', 'file:///etc/passwd', 'https://example.com:6000/'])
def test_private_and_odd_addresses_are_refused(url):
    with pytest.raises(previews.Blocked):
        previews._check_host(url)


def test_preview_is_fetched_once_then_cached(cl, tmp_path, monkeypatch):
    calls = []

    def fake(url):
        calls.append(url)
        return {'ok': True, 'title': 'tunes', 'description': None, 'image_file': None}

    monkeypatch.setattr(previews, 'build_preview', fake)
    for _ in range(3):
        res = cl.get('/link/preview?url=https://open.spotify.com/playlist/abc', headers=H)
        assert res.status_code == 200
        assert res.get_json()['title'] == 'tunes'
        assert res.get_json()['hostname'] == 'open.spotify.com'
    assert calls == ['https://open.spotify.com/playlist/abc']


def test_preview_needs_a_signed_in_user(cl):
    assert cl.get('/link/preview?url=https://example.com/').status_code == 401


def test_bad_urls_are_rejected(cl):
    assert cl.get('/link/preview?url=javascript:alert(1)', headers=H).status_code == 400


def test_image_names_are_checked(cl):
    assert cl.get('/link/preview/image/..%2F..%2Fdata%2Fnotes.db', headers=H).status_code == 404


def test_youtube_slogan_is_not_a_description():
    page = '<meta property="og:title" content="tunes"><meta property="og:description" content="Share your videos with friends, family, and the world">'
    assert previews.parse_meta(page)['description'] is None
