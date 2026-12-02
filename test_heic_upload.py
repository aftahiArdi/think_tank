"""HEIC/HEIF uploads are converted to JPEG so every browser can show them and
thumbnails work. Reuses the hand-built schema fixture from test_tags."""
import io
import os
import sqlite3

import pytest
from PIL import Image

import app as flask_app
from test_tags import client  # noqa: F401  (pytest fixture)

H = {"X-Think-Tank-User": "tester"}
ORIENTATION = 0x0112


@pytest.fixture
def heic_client(client, tmp_path, monkeypatch):  # noqa: F811
    monkeypatch.chdir(tmp_path)  # uploads/ is relative to the working directory
    monkeypatch.setattr(flask_app, "warm_thumbs", lambda filename: None)
    conn = sqlite3.connect(client._db_path)
    conn.execute("ALTER TABLE idea_media ADD COLUMN created_at TEXT")
    conn.execute("INSERT INTO ideas (id, content, timestamp, user_id) VALUES (7, 'photo', '2026-11-27 10:00:00', 1)")
    conn.commit()
    conn.close()
    return client


def _heic_bytes(size=(40, 20), orientation=None):
    """A real HEIC file: red left half, blue right half."""
    im = Image.new("RGB", size, "red")
    im.paste("blue", (size[0] // 2, 0, size[0], size[1]))
    kwargs = {}
    if orientation:
        exif = Image.Exif()
        exif[ORIENTATION] = orientation
        kwargs["exif"] = exif.tobytes()
    buf = io.BytesIO()
    im.save(buf, format="HEIF", quality=95, **kwargs)
    return buf.getvalue()


def _upload(client, data, filename, content_type):
    return client.post(
        "/upload",
        data={"idea_id": "7", "file": (io.BytesIO(data), filename, content_type)},
        content_type="multipart/form-data",
        headers=H,
    )


def _media_rows(client):
    conn = sqlite3.connect(client._db_path)
    rows = conn.execute("SELECT filename, original_name, media_type, file_size FROM idea_media").fetchall()
    conn.close()
    return rows


@pytest.mark.parametrize("content_type", ["image/heic", "application/octet-stream", ""])
def test_heic_is_stored_as_jpeg(heic_client, content_type):
    resp = _upload(heic_client, _heic_bytes(), "IMG_0001.HEIC", content_type)
    assert resp.status_code == 201, resp.get_json()
    body = resp.get_json()
    assert body["filename"] == "tester/7_IMG_0001.jpg"
    assert body["url"].endswith(".jpg")

    [(filename, original, media_type, size)] = _media_rows(heic_client)
    assert filename == "tester/7_IMG_0001.jpg"
    assert original == "IMG_0001.HEIC"
    assert media_type == "image"
    path = os.path.join("uploads", filename)
    assert size == os.path.getsize(path)
    with Image.open(path) as im:
        assert im.format == "JPEG"
        assert im.size == (40, 20)
    # The original is kept on disk, untouched.
    assert os.path.isfile(os.path.join("uploads", "tester", "7_IMG_0001.HEIC"))


def test_heic_rotation_is_baked_in(heic_client):
    # Orientation 6 = "rotate 90° clockwise to display", as the iPhone writes for portrait shots.
    resp = _upload(heic_client, _heic_bytes(orientation=6), "portrait.heic", "image/heic")
    assert resp.status_code == 201
    with Image.open(os.path.join("uploads", resp.get_json()["filename"])) as im:
        assert im.size == (20, 40)
        assert im.getexif().get(ORIENTATION, 1) == 1  # not rotated a second time by viewers
        r, g, b = im.convert("RGB").getpixel((10, 5))
        assert r > 200 and b < 60  # red half is now on top


def test_heic_jpeg_can_be_thumbnailed(heic_client):
    resp = _upload(heic_client, _heic_bytes(size=(600, 300)), "big.heif", "image/heif")
    assert resp.status_code == 201
    assert flask_app._make_thumb(resp.get_json()["filename"], 240) is not None


def test_broken_heic_is_kept_rather_than_lost(heic_client):
    resp = _upload(heic_client, b"not really a heic", "bad.heic", "image/heic")
    assert resp.status_code == 201
    assert resp.get_json()["filename"] == "tester/7_bad.heic"


def test_non_heic_images_are_untouched(heic_client):
    buf = io.BytesIO()
    Image.new("RGB", (10, 10), "green").save(buf, format="PNG")
    resp = _upload(heic_client, buf.getvalue(), "shot.png", "image/png")
    assert resp.status_code == 201
    assert resp.get_json()["filename"] == "tester/7_shot.png"
