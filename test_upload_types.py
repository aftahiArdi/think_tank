"""Uploads are served with a type the server chose, never the uploader's: a
file can't get the browser to run it as a page or script on the app's origin."""
import os

import pytest

from test_music import ME, base_cl, cl, sql, upload  # noqa: F401

PAGE = b"<html><script>alert(1)</script></html>"


@pytest.mark.parametrize("name,declared", [
    ("evil.html", "image/png"), ("evil.html", "audio/mpeg"), ("evil.svg", "image/svg+xml"),
    ("evil.xhtml", "video/mp4"), ("evil.js", "image/jpeg"), ("noext", "image/png"),
    ("evil.svg", "image/png"), ("evil.htm", "video/quicktime"),
])
def test_media_must_have_a_media_extension(cl, name, declared):
    r = upload(cl, name, declared, PAGE)
    assert r.status_code == 400
    assert sql("SELECT COUNT(*) FROM idea_media WHERE idea_id = 50")[0][0] == 0


@pytest.mark.parametrize("name,declared,kind,served", [
    ("IMG_1.JPG", "image/jpeg", "image", "image/jpeg"),
    ("shot.png", "image/png", "image", "image/png"),
    ("clip.MOV", "video/quicktime", "video", "video/quicktime"),
    ("clip.mp4", "video/mp4", "video", "video/mp4"),
    ("voice-memo.m4a", "audio/mp4", "audio", "audio/mp4"),
    ("voice-memo.webm", "audio/webm", "audio", "audio/webm"),
    ("final master.wav", "audio/wav", "audio", "audio/wav"),
    ("mix.flac", "", "audio", "audio/flac"),
])
def test_real_media_still_uploads_and_plays_inline(cl, name, declared, kind, served):
    r = upload(cl, name, declared, b"\x00\x01data")
    assert r.status_code == 201, r.get_json()
    assert sql("SELECT media_type FROM idea_media WHERE idea_id = 50")[0][0] == kind
    s = cl.get(r.get_json()["url"].replace("/api/flask", ""), headers=ME)
    assert s.status_code == 200 and s.mimetype == served
    assert (s.headers.get("Content-Disposition") or "").startswith("inline") or "Content-Disposition" not in s.headers
    assert s.headers["X-Content-Type-Options"] == "nosniff"


@pytest.mark.parametrize("name", ["old.html", "old.svg", "old.js"])
def test_a_bad_file_already_on_disk_is_only_ever_downloaded(cl, name):
    # As if uploaded before the extension check existed.
    os.makedirs("uploads/me", exist_ok=True)
    with open(f"uploads/me/50_{name}", "wb") as f:
        f.write(PAGE)
    sql("INSERT INTO idea_media (idea_id, filename, original_name, media_type, file_size, created_at) "
        "VALUES (50, ?, ?, 'image', 10, '2026-01-01 10:00:00')", (f"me/50_{name}", name))
    s = cl.get(f"/uploads/me/50_{name}", headers=ME)
    assert s.status_code == 200
    assert s.mimetype == "application/octet-stream"
    assert s.headers["Content-Disposition"].startswith("attachment")
    # The thumbnail route falls back to the same serving.
    t = cl.get(f"/uploads/thumb/240/me/50_{name}", headers=ME)
    assert t.mimetype == "application/octet-stream"
