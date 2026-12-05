import os
import io
import subprocess
import time
import app
import music
import music_playlists
from PIL import Image


def fake_download(key, folder, progress, output_format):
    time.sleep(1.5)
    progress(0.42)
    time.sleep(1.5)
    progress(phase="finishing")
    time.sleep(1.5)
    path = os.path.join(folder, f"synthetic.{output_format}")
    subprocess.run(
        ["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440",
         "-t", "0.3", path],
        check=True,
    )
    return {"path": path, "title": "Synthetic lab song", "artist": "Fixture", "artwork": None}


music._fetch = fake_download
music._fetch_cover = lambda *args: (None, None)
_fixture = io.BytesIO()
Image.new("RGB", (320, 320), "navy").save(_fixture, "JPEG")
music._download_image = lambda url: _fixture.getvalue()
music_playlists._youtube = lambda ident: (
    {"title": "Synthetic playlist", "thumbnail": "https://i.ytimg.com/fixture.jpg"},
    [{"id": "dQw4w9WgXcQ", "title": "First playlist track"}, {"id": "AAAAAAAAAAA", "title": "Second playlist track"}],
    2, False,
)
application = app.app
