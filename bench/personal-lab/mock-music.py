import os
import time
import app
import music


def fake_download(key, folder, progress, output_format):
    time.sleep(1.5)
    progress(0.42)
    time.sleep(1.5)
    progress(phase="finishing")
    time.sleep(1.5)
    path = os.path.join(folder, f"synthetic.{output_format}")
    with open(path, "wb") as out:
        out.write(b"synthetic audio")
    return {"path": path, "title": "Synthetic lab song", "artist": "Fixture", "artwork": None}


music._fetch = fake_download
music._fetch_cover = lambda *args: (None, None)
application = app.app
