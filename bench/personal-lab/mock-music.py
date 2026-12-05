import os
import io
import subprocess
import time
from types import SimpleNamespace
import app
import music
import music_playlists
from PIL import Image
from spotdl.types.song import Song


def synthetic_audio(folder, progress, output_format):
    time.sleep(1.5)
    progress(0.42)
    time.sleep(1.5)
    progress(phase="finishing")
    time.sleep(1.5)
    path = os.path.join(folder, f"track.{output_format}")
    subprocess.run(
        ["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440",
         "-t", "0.3", path],
        check=True,
    )
    return path


real_fetch = music._fetch


def fake_fetch(key, folder, progress, output_format):
    if key.startswith("sp:"):
        return real_fetch(key, folder, progress, output_format)
    path = synthetic_audio(folder, progress, output_format)
    return {"path": path, "title": "Synthetic lab song", "artist": "Fixture", "artwork": None}


spotify_cover = "https://image-cdn-fa.spotifycdn.com/playlist-fixture.jpg"
album_cover = "https://i.scdn.co/image/album-fixture"
spotify_tracks = {"A" * 22: "First Spotify track", "B" * 22: "Second Spotify track"}
video_url = "https://music.youtube.com/watch?v=dQw4w9WgXcQ"


class SpotifyFixture:
    def playlist(self, ident, **kwargs):
        return {"name": "Synthetic Spotify playlist", "images": [{"url": spotify_cover}]}

    def playlist_items(self, ident, **kwargs):
        return {"total": len(spotify_tracks), "items": [
            {"item": {"id": track_id, "name": title, "type": "track",
                      "album": {"images": [{"url": album_cover}]}}}
            for track_id, title in spotify_tracks.items()
        ]}


def fake_spotify_song(url):
    return SimpleNamespace(name=spotify_tracks[url.rsplit("/", 1)[-1]], artist="Fixture", cover_url=album_cover)


def download_spotify_match(video_id, folder, progress, output_format):
    assert video_id == "dQw4w9WgXcQ"
    synthetic_audio(folder, progress, output_format)


music._fetch = fake_fetch
music._spotify_client = SpotifyFixture
music._spotdl_instance = lambda: SimpleNamespace(downloader=SimpleNamespace(search=lambda song: video_url))
music._download_audio = download_spotify_match
Song.from_url = staticmethod(fake_spotify_song)
_fixture = io.BytesIO()
Image.new("RGB", (320, 320), "navy").save(_fixture, "JPEG")
music._download_image = lambda url: _fixture.getvalue() if music_playlists.safe_artwork(url) else None
music_playlists._youtube = lambda ident: (
    {"title": "Synthetic playlist", "thumbnail": "https://i.ytimg.com/fixture.jpg"},
    [{"id": "dQw4w9WgXcQ", "title": "First playlist track"}, {"id": "AAAAAAAAAAA", "title": "Second playlist track"}],
    2, False,
)
application = app.app
