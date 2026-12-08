"""YouTube Music downloads attached to a note, and non-media file attachments."""
import io
import os
import sqlite3
import threading
import time
import zipfile

import pytest

import app as flask_app
import music
import music_playlists
from test_google_auth import cl as base_cl, ident, SERVER  # noqa: F401

VID = "dQw4w9WgXcQ"
KEY = f"yt:{VID}"
SP = "4cOdK2wGLETKBW3PvgPWqT"
LINK = f"https://music.youtube.com/watch?v={VID}&si=abc"
ME = {"X-Think-Tank-User": "me"}


def sql(q, args=()):
    conn = sqlite3.connect("notes.db")
    rows = conn.execute(q, args).fetchall()
    conn.commit()
    conn.close()
    return rows


@pytest.fixture
def cl(base_cl, monkeypatch):  # noqa: F811
    monkeypatch.setenv("MUSIC_USERS", "me")
    # Production runs from /app, which is also where Flask resolves uploads/.
    monkeypatch.setattr(flask_app.app, "root_path", os.getcwd())
    # Covers come from the network in production; tests never reach it.
    monkeypatch.setattr(music, "_download_image", lambda url: None)
    sql("INSERT INTO ideas (id, content, timestamp, user_id) VALUES (50, ?, '2026-01-01 10:00:00', 1)",
        (f"listen {LINK}",))
    return base_cl


def fake_fetch(key, folder, progress, output_format):
    progress(0.5)
    path = os.path.join(folder, f"x.{output_format}")
    with open(path, "wb") as f:
        f.write(b"audio-bytes")
    return {"path": path, "title": "Song: Name / Live", "artist": "The Band",
            "artwork": "https://i.ytimg.com/vi/x/hqdefault.jpg"}


def wait(cl, status):
    for _ in range(200):
        track = cl.get("/ideas/50/music", headers=ME).get_json()["tracks"][0]
        if track["status"] == status:
            return track
        time.sleep(0.02)
    raise AssertionError(f"never became {status}: {track}")


@pytest.mark.parametrize("text,ids", [
    (f"a {LINK} b", [VID]),
    (f"https://music.youtube.com/watch?si=1&v={VID}", [VID]),
    (f"{LINK} {LINK}", [VID]),
    (f"https://www.youtube.com/watch?v={VID}", [VID]),
    (f"https://youtube.com/watch?v={VID}&t=42s", [VID]),
    (f"https://m.youtube.com/watch?v={VID}", [VID]),
    (f"https://youtu.be/{VID}", [VID]),
    (f"https://youtu.be/{VID}?si=abc", [VID]),
    (f"https://www.youtube.com/watch?v={VID} and {LINK}", [VID]),
    (f"https://music.youtube.com.evil.com/watch?v={VID}", []),
    (f"https://evil.com/?u=https://youtu.be.evil.com/{VID}", []),
    (f"https://youtu.be/{VID}EXTRA", []),
    (f"https://music.youtube.com/watch?v={VID}EXTRA", []),
    ("https://music.youtube.com/playlist?list=PL123", []),
    ("https://www.youtube.com/@somechannel", []),
])
def test_youtube_and_youtube_music_video_links_count(text, ids):
    assert music.track_keys(text) == [f"yt:{i}" for i in ids]


@pytest.mark.parametrize("text,ids", [
    (f"https://open.spotify.com/track/{SP}?si=x", [SP]),
    (f"https://open.spotify.com/intl-de/track/{SP}", [SP]),
    (f"https://open.spotify.com/album/{SP}", []),
    (f"https://open.spotify.com.evil.com/track/{SP}", []),
])
def test_spotify_track_links_count(text, ids):
    assert music.track_keys(text) == [f"sp:{i}" for i in ids]


def test_both_kinds_in_one_note_keep_their_order():
    assert music.track_keys(f"https://open.spotify.com/track/{SP} then {LINK}") == [f"sp:{SP}", KEY]


PLAYLIST_ID = "OLAK5uy_syntheticAlbumExample"
PLAYLIST = f"https://music.youtube.com/playlist?list={PLAYLIST_ID}&si=synthetic"


def test_playlist_detection_uses_exact_hosts_and_playlist_id():
    text = f"{PLAYLIST} https://open.spotify.com/intl-en/playlist/{SP} {PLAYLIST}"
    assert music_playlists.playlist_keys(text) == [f"yt:{PLAYLIST_ID}", f"sp:{SP}"]
    assert music_playlists.playlist_keys(PLAYLIST.replace("youtube.com", "youtube.com.example")) == []
    assert music_playlists.playlist_keys(LINK + "&list=" + PLAYLIST_ID) == []
    assert music_playlists.playlist_keys(f"https://evil.example/?redirect={PLAYLIST}") == []


def test_playlist_must_be_in_note_and_only_listed_tracks_can_download(cl, monkeypatch):
    sql("UPDATE ideas SET content = ? WHERE id = 50", (PLAYLIST,))
    calls = []

    def load(ident):
        calls.append(ident)
        return {"title": "Synthetic YouTube album"}, [
            {"id": VID, "title": "First track"},
            {"id": VID, "title": "First track"},
            {"id": "aaaaaaaaaaa", "title": "Unavailable", "availability": "private"},
        ], 3, False

    monkeypatch.setattr(music_playlists, "_youtube", load)
    monkeypatch.setattr(music, "_fetch", fake_fetch)
    music_url = "/ideas/50/music"
    playlist_url = music_url + "/playlist"
    playlist_key = f"yt:{PLAYLIST_ID}"
    first = cl.get(music_url, headers=ME).get_json()
    assert first["playlists"][0]["entries"] is None and first["tracks"] == []
    assert cl.post(playlist_url, json={"key": "yt:DifferentPlaylistId"}, headers=ME).status_code == 400
    assert cl.post(music_url, json={"key": KEY}, headers=ME).status_code == 400
    for _ in range(2):
        result = cl.post(playlist_url, json={"key": playlist_key}, headers=ME)
        assert result.status_code == 200
        entry = result.get_json()["entries"][0]
        assert (entry["key"], entry["title"]) == (KEY, "First track")
        assert result.get_json()["artwork"].startswith("/api/flask/")
    assert calls == [PLAYLIST_ID]
    assert cl.post(music_url, json={"key": "yt:aaaaaaaaaaa"}, headers=ME).status_code == 400
    assert cl.post(music_url, json={"key": KEY}, headers=ME).status_code == 202
    assert wait(cl, "ready")["url"].endswith(f".yt-{VID}.mp3")


def test_spotify_playlist_handles_current_and_legacy_item_fields():
    cover = "https://image-cdn-fa.spotifycdn.com/playlist-cover"
    album_cover = "https://i.scdn.co/image/album-cover"

    class Spotify:
        def playlist(self, ident, fields):
            return {"name": "Synthetic Spotify playlist", "images": [{"url": cover}]}

        def playlist_items(self, ident, **options):
            assert options["limit"] == 50
            return {"items": [
                {"item": {"id": SP, "name": "First track", "type": "track",
                          "album": {"images": [{"url": album_cover}]}}},
                {"track": {"id": "1" * 22, "name": "Second track", "type": "track"}},
                {"item": {"id": "2" * 22, "name": "Podcast", "type": "episode"}},
            ], "next": None}

    result = music_playlists.load_playlist(f"sp:{SP}", Spotify)
    assert result["title"] == "Synthetic Spotify playlist"
    assert result["artwork"] == cover
    assert [entry["key"] for entry in result["entries"]] == [f"sp:{SP}", "sp:" + "1" * 22]
    assert result["entries"][0]["artwork"] == album_cover


def test_spotify_playlist_artwork_is_refreshed_from_preexisting_cache():
    key = f"sp:{SP}"
    with sqlite3.connect(":memory:") as conn:
        music_playlists.ensure_schema(conn)
        conn.execute("INSERT INTO music_playlists VALUES (?, ?, unixepoch())",
                     (key, '{"title":"Cached Spotify playlist","entry_count":1,"artwork":null}'))
        assert music_playlists.cached_playlist(conn, key, fresh=True) is None

        artwork = "https://image-cdn-fa.spotifycdn.com/playlist-cover"
        music_playlists.store_playlist(conn, key, {"entry_count": 1, "artwork": artwork})
        assert music_playlists.cached_playlist(conn, key, fresh=True)["artwork"] == artwork


def seed_playlist(size, *, previous=0):
    sql("UPDATE ideas SET content = ? WHERE id = 50", (PLAYLIST,))
    with flask_app.get_conn() as conn:
        music._schema(conn)
        entries = [{"key": f"yt:{n:011}", "title": f"Track {n}"} for n in range(size)]
        key = f"yt:{PLAYLIST_ID}"
        music_playlists.store_playlist(conn, key, {
            "title": "Synthetic album", "entry_count": size, "entries": entries, "truncated": False,
        })
        if previous:
            conn.execute("INSERT INTO music_quota_usage VALUES (1, ?, ?)", (music._today(), previous))
    return key


@pytest.mark.parametrize("size,previous,expected", [(31, 0, 422), (3, 28, 429)])
def test_playlist_refuses_entire_batch_over_size_or_daily_limit(cl, size, previous, expected):
    key = seed_playlist(size, previous=previous)
    response = cl.post("/ideas/50/music/playlist-download", json={"key": key}, headers=ME)
    assert response.status_code == expected
    assert sql("SELECT COUNT(*) FROM music_jobs") == [(0,)]
    assert sql("SELECT COUNT(*) FROM music_playlist_batches") == [(0,)]


def test_playlist_reserves_quota_with_progress_and_saves_one_mp3_zip(cl, monkeypatch):
    key = seed_playlist(2, previous=28)
    entered = threading.Event()
    proceed = threading.Event()

    def slow_fetch(track, folder, progress, fmt):
        assert fmt == "mp3"
        progress(0.5)
        entered.set()
        assert proceed.wait(4)
        return fake_fetch(track, folder, progress, fmt)

    monkeypatch.setattr(music, "_fetch", slow_fetch)
    url = "/ideas/50/music/playlist-download"
    try:
        assert cl.post(url, json={"key": key}, headers=ME).status_code == 202
        assert entered.wait(4)
        assert cl.post(url, json={"key": key}, headers=ME).status_code == 202
        summary = cl.get("/ideas/50/music", headers=ME).get_json()
        assert summary["left_today"] == 0
        progress = summary["playlists"][0]["batch"]
        assert (progress["status"], progress["total"], progress["progress"]) == ("running", 2, 0.25)
        assert sum(track["status"] == "queued" for track in summary["tracks"]) == 1
        assert cl.get("/ideas/50/music/playlist-zip", query_string={"playlist": key}, headers=ME).status_code == 409
    finally:
        proceed.set()
    for _ in range(200):
        result = cl.get("/ideas/50/music", headers=ME).get_json()
        if result["playlists"][0]["batch"]["status"] == "done":
            break
        time.sleep(0.02)
    assert result["playlists"][0]["batch"]["saved"] == 2
    assert result["left_today"] == 0
    archive = cl.get("/ideas/50/music/playlist-zip", query_string={"playlist": key}, headers=ME)
    assert archive.status_code == 200 and archive.mimetype == "application/zip"
    with zipfile.ZipFile(io.BytesIO(archive.data)) as out:
        assert out.namelist() == ["01 - Track_0.mp3", "02 - Track_1.mp3"]
        assert out.read(out.namelist()[0]) == b"audio-bytes"


def test_default_download_attaches_an_mp3_to_the_note(cl, monkeypatch):
    monkeypatch.setattr(music, "_fetch", fake_fetch)
    first = cl.get("/ideas/50/music", headers=ME).get_json()
    assert first["enabled"] is True and first["tracks"][0]["status"] == "idle"
    assert cl.post("/ideas/50/music", json={"key": KEY}, headers=ME).status_code == 202
    track = wait(cl, "ready")
    name = f"me/50_The_Band_-_Song__Name___Live.yt-{VID}.mp3"
    assert track["url"] == f"/api/flask/uploads/{name}"
    assert (track["title"], track["artist"], track["key"]) == ("Song: Name / Live", "The Band", KEY)
    assert track["artwork"] == None  # no cover in tests; never a remote URL
    assert sql("SELECT filename, media_type, file_size FROM idea_media") == [(name, "audio", 11)]
    assert sql("SELECT media_type, has_media FROM ideas WHERE id = 50") == [("audio", 1)]
    assert sql("SELECT downloads, saved_bytes FROM ops_youtube_daily") == [(1, 11)]
    served = cl.get(f"/uploads/{name}", headers=ME)
    assert served.mimetype == "audio/mpeg" and served.data == b"audio-bytes"
    part = cl.get(f"/uploads/{name}", headers={**ME, "Range": "bytes=0-4"})
    assert part.status_code == 206 and part.data == b"audio"


def test_existing_m4a_exports_as_mp3_without_a_second_attachment(cl, monkeypatch):
    monkeypatch.setattr(music, "_fetch", fake_fetch)
    assert cl.post("/ideas/50/music", json={"key": KEY, "format": "m4a"}, headers=ME).status_code == 202
    for _ in range(200):
        result = cl.get("/ideas/50/music", headers=ME).get_json()
        if result["tracks"][1]["status"] == "ready":
            break
        time.sleep(0.02)
    mp3, m4a = result["tracks"]
    assert (mp3["format"], mp3["status"]) == ("mp3", "idle")
    assert m4a["url"].endswith(f".yt-{VID}.m4a")
    assert cl.get(m4a["url"].replace("/api/flask", ""), headers=ME).mimetype == "audio/mp4"
    assert cl.post("/ideas/50/music", json={"key": KEY}, headers=ME).status_code == 200

    def encode(command, *, stdout, **kwargs):
        assert command[0] == "ffmpeg" and "libmp3lame" in command
        stdout.write(b"encoded-mp3")

    monkeypatch.setattr(music.subprocess, "run", encode)
    export = m4a["url"].replace("/api/flask/uploads/", "/music/export/mp3/")
    assert cl.get(export, headers={"X-Think-Tank-User": "nobody"}).status_code == 404
    saved = cl.get(export, headers=ME)
    assert saved.status_code == 200 and saved.mimetype == "audio/mpeg"
    assert saved.data == b"encoded-mp3"
    assert saved.headers["Cache-Control"] == "private, no-store"
    assert sql("SELECT COUNT(*) FROM idea_media") == [(1,)]
    assert cl.get("/ideas/50/music", headers=ME).get_json()["left_today"] == 29


def test_remove_download_preserves_the_note_and_unrelated_files(cl, monkeypatch):
    monkeypatch.setattr(music, "_fetch", fake_fetch)
    assert cl.post("/ideas/50/music", json={"key": KEY}, headers=ME).status_code == 202
    mp3 = wait(cl, "ready")["url"]
    m4a = upload(cl, f"legacy.yt-{VID}.m4a", "audio/mp4").get_json()["url"]
    doc = upload(cl, "keep.txt", "text/plain").get_json()["url"]
    note = sql("SELECT content FROM ideas WHERE id = 50")

    assert cl.delete("/ideas/50/music", json={"key": KEY}, headers={"X-Think-Tank-User": "other"}).status_code == 404
    removed = cl.delete("/ideas/50/music", json={"key": KEY}, headers=ME)
    assert removed.status_code == 200
    assert set(removed.get_json()["urls"]) == {mp3, m4a}
    assert sql("SELECT content FROM ideas WHERE id = 50") == note
    assert sql("SELECT media_type, has_media FROM ideas WHERE id = 50") == [("file", 1)]
    for url in (mp3, m4a):
        assert not os.path.exists(url.removeprefix("/api/flask/"))
        assert cl.get(url.replace("/api/flask", ""), headers=ME).status_code == 404
    assert cl.get(doc.replace("/api/flask", ""), headers=ME).status_code == 200
    assert cl.get("/ideas/50/music", headers=ME).get_json()["left_today"] == 29
    again = cl.delete("/ideas/50/music", json={"key": KEY}, headers=ME)
    assert again.status_code == 200 and again.get_json()["urls"] == []


@pytest.mark.parametrize("output_format", ["wav", None, ["mp3"]])
def test_unsupported_download_formats_are_rejected(cl, output_format):
    response = cl.post("/ideas/50/music", json={"key": KEY, "format": output_format}, headers=ME)
    assert response.status_code == 400


def test_a_second_tap_does_not_download_twice(cl, monkeypatch):
    calls = []

    def slow(key, folder, progress, output_format):
        calls.append(key)
        time.sleep(0.2)
        return fake_fetch(key, folder, progress, output_format)

    monkeypatch.setattr(music, "_fetch", slow)
    cl.post("/ideas/50/music", json={"key": KEY}, headers=ME)
    cl.post("/ideas/50/music", json={"key": KEY}, headers=ME)
    wait(cl, "ready")
    assert cl.post("/ideas/50/music", json={"key": KEY}, headers=ME).status_code == 200
    assert calls == [KEY]
    assert sql("SELECT COUNT(*) FROM idea_media") == [(1,)]


def test_download_reports_finding_transfer_and_finishing(cl, monkeypatch):
    begin = threading.Event()
    finish = threading.Event()
    save = threading.Event()

    def controlled(key, folder, progress, output_format):
        assert begin.wait(5)
        result = fake_fetch(key, folder, progress, output_format)
        assert finish.wait(5)
        progress(phase="finishing")
        assert save.wait(5)
        return result

    def wait_for_phase(phase):
        for _ in range(200):
            track = cl.get("/ideas/50/music", headers=ME).get_json()["tracks"][0]
            if track.get("phase") == phase:
                return track
            time.sleep(0.02)
        raise AssertionError(f"Phase {phase} did not arrive: {track}")

    monkeypatch.setattr(music, "_fetch", controlled)
    assert cl.post("/ideas/50/music", json={"key": KEY}, headers=ME).status_code == 202
    try:
        assert wait_for_phase("finding")["progress"] == 0
        begin.set()
        assert wait_for_phase("transferring")["progress"] == 0.5
        finish.set()
        assert wait_for_phase("finishing")["status"] == "downloading"
    finally:
        begin.set()
        finish.set()
        save.set()
    assert wait(cl, "ready")["progress"] == 1


def test_failure_is_reported_and_can_be_retried(cl, monkeypatch):
    def boom(*_):
        raise RuntimeError("ERROR: secret /app/path detail")

    monkeypatch.setattr(music, "_fetch", boom)
    cl.post("/ideas/50/music", json={"key": KEY}, headers=ME)
    track = wait(cl, "error")
    assert track["error"] and "/app/path" not in track["error"]
    monkeypatch.setattr(music, "_fetch", fake_fetch)
    cl.post("/ideas/50/music", json={"key": KEY}, headers=ME)
    wait(cl, "ready")


def test_note_deleted_mid_download_leaves_nothing_behind(cl, monkeypatch):
    def deleting(key, folder, progress, output_format):
        sql("DELETE FROM ideas WHERE id = 50")
        return fake_fetch(key, folder, progress, output_format)

    monkeypatch.setattr(music, "_fetch", deleting)
    cl.post("/ideas/50/music", json={"key": KEY}, headers=ME)
    for _ in range(200):
        if not sql("SELECT 1 FROM music_jobs WHERE status = 'downloading'"):
            break
        time.sleep(0.02)
    assert sql("SELECT COUNT(*) FROM idea_media") == [(0,)]
    assert [f for _, _, files in os.walk("uploads") for f in files] == []


def test_only_listed_users_can_download(cl, monkeypatch):
    monkeypatch.setenv("MUSIC_USERS", "someoneelse")
    assert cl.get("/ideas/50/music", headers=ME).get_json() == {"enabled": False, "tracks": [], "can_remove": True}
    assert cl.post("/ideas/50/music", json={"key": KEY}, headers=ME).status_code == 403


def test_cannot_download_a_link_that_is_not_in_the_note(cl):
    assert cl.post("/ideas/50/music", json={"key": "yt:aaaaaaaaaaa"}, headers=ME).status_code == 400
    assert cl.post("/ideas/999/music", json={"key": KEY}, headers=ME).status_code == 404


def upload(cl, filename, content_type, data=b"hello"):
    return cl.post("/upload", data={"idea_id": "50", "file": (io.BytesIO(data), filename, content_type)},
                   content_type="multipart/form-data", headers=ME)


@pytest.mark.parametrize("filename,content_type", [
    ("paper.pdf", "application/pdf"), ("notes.md", ""), ("data.csv", "text/csv"),
    ("a.docx", "application/octet-stream"), ("stems.zip", "application/zip"),
    ("trick.pdf", "image/svg+xml"),
])
def test_documents_are_stored_and_only_ever_downloaded(cl, filename, content_type):
    res = upload(cl, filename, content_type)
    assert res.status_code == 201, res.get_json()
    assert sql("SELECT media_type FROM idea_media") == [("file",)]
    name = res.get_json()["filename"]
    for path in (f"/uploads/{name}", f"/uploads/thumb/240/{name}"):
        served = cl.get(path, headers=ME)
        assert served.headers["Content-Disposition"].startswith("attachment")
        assert filename in served.headers["Content-Disposition"]
        assert served.mimetype == "application/octet-stream"
        assert served.headers["X-Content-Type-Options"] == "nosniff"


@pytest.mark.parametrize("filename", ["x.html", "x.js", "x.exe", "x.sh", "noextension"])
def test_other_file_types_are_still_refused(cl, filename):
    assert upload(cl, filename, "application/octet-stream").status_code == 400


@pytest.mark.parametrize("filename,mime", [("a.m4a", "audio/mp4"), ("a.mp3", "audio/mpeg"),
                                            ("a.flac", "audio/flac"), ("a.wav", "audio/wav")])
def test_music_uploads_without_a_type_are_audio(cl, filename, mime):
    res = upload(cl, filename, "")
    assert res.status_code == 201, res.get_json()
    assert sql("SELECT media_type FROM idea_media") == [("audio",)]
    assert cl.get(f"/uploads/{res.get_json()['filename']}", headers=ME).mimetype == mime


def test_job_state_lives_in_the_database_not_one_process(cl, monkeypatch):
    """Another worker process (or a restart) must see a download in progress."""
    started = []
    monkeypatch.setattr(music, "_fetch", lambda *a: started.append(a) or time.sleep(0.3) or fake_fetch(*a))
    cl.post("/ideas/50/music", json={"key": KEY}, headers=ME)
    assert sql("SELECT status FROM music_jobs WHERE idea_id = 50 AND track = ?", (f"{KEY}.mp3",)) == [("downloading",)]
    wait(cl, "ready")
    assert len(started) == 1


def test_a_download_orphaned_by_a_crash_can_be_restarted(cl, monkeypatch):
    monkeypatch.setattr(music, "_fetch", fake_fetch)
    cl.get("/ideas/50/music", headers=ME)  # creates the table
    sql("INSERT INTO music_jobs (idea_id, track, status, progress, updated_at) "
        "VALUES (50, ?, 'downloading', 0.4, '2000-01-01 00:00:00')", (f"{KEY}.mp3",))
    assert cl.post("/ideas/50/music", json={"key": KEY}, headers=ME).status_code == 202
    wait(cl, "ready")


def test_spotify_link_downloads_too(cl, monkeypatch):
    sql("UPDATE ideas SET content = ? WHERE id = 50", (f"https://open.spotify.com/track/{SP}",))
    seen = []
    monkeypatch.setattr(music, "_fetch", lambda k, *a: seen.append(k) or fake_fetch(k, *a))
    assert cl.post("/ideas/50/music", json={"key": f"sp:{SP}"}, headers=ME).status_code == 202
    track = wait(cl, "ready")
    assert seen == [f"sp:{SP}"] and track["url"].endswith(f".sp-{SP}.mp3")


def test_thirty_downloads_a_day_per_person(cl, monkeypatch):
    monkeypatch.setattr(music, "_fetch", fake_fetch)
    ids = [f"{n:011d}" for n in range(31)]
    sql("UPDATE ideas SET content = ? WHERE id = 50",
        (" ".join(f"https://music.youtube.com/watch?v={i}" for i in ids),))
    for i in ids[:30]:
        assert cl.post("/ideas/50/music", json={"key": f"yt:{i}"}, headers=ME).status_code == 202
    res = cl.post("/ideas/50/music", json={"key": f"yt:{ids[30]}"}, headers=ME)
    assert res.status_code == 429 and "30" in res.get_json()["error"]
    status = cl.get("/ideas/50/music", headers=ME).get_json()
    assert status["left_today"] == 0


def test_failed_downloads_do_not_use_up_the_daily_limit(cl, monkeypatch):
    def boom(*_):
        raise RuntimeError("nope")

    monkeypatch.setattr(music, "_fetch", boom)
    cl.post("/ideas/50/music", json={"key": KEY}, headers=ME)
    wait(cl, "error")
    assert cl.get("/ideas/50/music", headers=ME).get_json()["left_today"] == 30


def test_songs_over_500_mb_are_skipped_with_a_clear_message(cl, monkeypatch):
    def huge(key, folder, progress, output_format):
        raise music.TooLarge()
    monkeypatch.setattr(music, "_fetch", huge)
    cl.post("/ideas/50/music", json={"key": KEY}, headers=ME)
    track = wait(cl, "error")
    assert "500 MB" in track["error"]
    assert sql("SELECT COUNT(*) FROM idea_media WHERE idea_id = 50")[0][0] == 0
    assert cl.get("/ideas/50/music", headers=ME).get_json()["left_today"] == 30


def test_download_asks_youtube_to_stop_at_500_mb(monkeypatch, tmp_path):
    seen = {}

    class FakeYDL:
        def __init__(self, opts):
            seen.update(opts)
        def __enter__(self):
            return self
        def __exit__(self, *a):
            return False
        def extract_info(self, url, download):
            seen["url"] = url
            return {"filesize": 600 * 1024 * 1024}

    import sys
    import types
    monkeypatch.setitem(sys.modules, "yt_dlp", types.SimpleNamespace(YoutubeDL=FakeYDL))
    with pytest.raises(music.TooLarge):
        music._download_audio(VID, str(tmp_path), lambda p: None)
    assert seen["max_filesize"] == 500 * 1024 * 1024
    assert seen["postprocessors"][0]["preferredcodec"] == "mp3"
    assert seen["url"] == f"https://www.youtube.com/watch?v={VID}"


def test_uploaded_audio_is_stored_byte_for_byte(cl):
    data = os.urandom(300_000) + b"RIFF-not-really"
    r = upload(cl, "final master.wav", "audio/wav", data)
    assert r.status_code == 201, r.get_json()
    served = cl.get(r.get_json()["url"].replace("/api/flask", ""), headers=ME)
    assert served.status_code == 200 and served.data == data


def _jpeg(w, h, fill, bars=0):
    import io
    from PIL import Image, ImageDraw
    im = Image.new("RGB", (w, h), (0, 0, 0))
    ImageDraw.Draw(im).rectangle((0, bars, w - 1, h - 1 - bars), fill=fill)
    out = io.BytesIO()
    im.save(out, "JPEG")
    return out.getvalue()


def test_cover_is_squared_without_letterbox_bars_and_gives_its_colours():
    from PIL import Image
    import io
    jpeg, palette = music._square_cover(_jpeg(480, 360, (200, 30, 40), bars=45))
    im = Image.open(io.BytesIO(jpeg))
    assert im.size == (600, 600)
    assert max(im.getpixel((5, 5))) > 150 and max(im.getpixel((595, 595))) > 150  # no black bars left
    assert palette and palette[0].startswith("#c")  # red first, not black


def test_covers_only_come_from_known_hosts_over_https(monkeypatch):
    monkeypatch.undo()  # the real _download_image
    for url in ["http://i.ytimg.com/vi/x/hqdefault.jpg", "https://evil.com/a.jpg",
                "https://i.ytimg.com.evil.com/a.jpg", "file:///etc/passwd", "", None]:
        assert music._download_image(url) is None


def test_downloaded_song_gets_a_local_cover_and_colours(cl, monkeypatch):
    monkeypatch.setattr(music, "_fetch", fake_fetch)
    monkeypatch.setattr(music, "_download_image", lambda url: _jpeg(640, 640, (20, 90, 200)))
    cl.post("/ideas/50/music", json={"key": KEY}, headers=ME)
    track = wait(cl, "ready")
    assert track["artwork"].startswith("/api/flask/music/cover/me/50_")
    assert track["palette"] and track["palette"][0].startswith("#")
    cover = cl.get(track["artwork"].replace("/api/flask", ""), headers=ME)
    assert cover.status_code == 200 and cover.mimetype == "image/jpeg"
    assert cover.headers["X-Content-Type-Options"] == "nosniff"
    # Anyone the note isn't shared with gets nothing.
    assert cl.get(track["artwork"].replace("/api/flask", "")).status_code == 404
    assert cl.get(track["artwork"].replace("/api/flask", ""), headers={"X-Think-Tank-User": "nobody"}).status_code == 404


def test_deleting_the_note_removes_the_song_and_its_cover(cl, monkeypatch):
    monkeypatch.setattr(music, "_fetch", fake_fetch)
    monkeypatch.setattr(music, "_download_image", lambda url: _jpeg(640, 640, (20, 90, 200)))
    cl.post("/ideas/50/music", json={"key": KEY}, headers=ME)
    wait(cl, "ready")
    (song,) = sql("SELECT filename FROM idea_media WHERE idea_id = 50")[0]
    cover = music._cover_path(song)
    assert os.path.isfile(os.path.join("uploads", song)) and os.path.isfile(cover)
    assert cl.delete("/ideas/50", headers=ME).status_code == 200
    assert not os.path.exists(os.path.join("uploads", song))
    assert not os.path.exists(cover)


def test_song_without_a_cover_never_points_at_a_remote_image(cl, monkeypatch):
    monkeypatch.setattr(music, "_fetch", fake_fetch)
    cl.post("/ideas/50/music", json={"key": KEY}, headers=ME)
    track = wait(cl, "ready")
    assert track["artwork"] is None and track["palette"] is None


def test_cover_route_cannot_escape_the_covers_folder(cl):
    for path in ["/music/cover/../../app.py", "/music/cover/..%2f..%2fapp.py", "/music/cover/me/../../notes.db"]:
        assert cl.get(path, headers=ME).status_code == 404


def test_a_music_jobs_table_from_an_older_version_is_upgraded(cl):
    sql("DROP TABLE IF EXISTS music_jobs")
    sql("CREATE TABLE music_jobs (idea_id INTEGER NOT NULL, track TEXT NOT NULL, status TEXT NOT NULL, "
        "progress REAL NOT NULL DEFAULT 0, error TEXT, title TEXT, artist TEXT, artwork TEXT, "
        "updated_at TEXT NOT NULL, PRIMARY KEY (idea_id, track))")
    r = cl.get("/ideas/50/music", headers=ME)
    assert r.status_code == 200 and r.get_json()["left_today"] == 30
    cols = {row[1] for row in sql("PRAGMA table_info(music_jobs)")}
    assert {"user_id", "day", "palette", "phase"} <= cols


def test_everyone_by_default_and_members_only_on_request(monkeypatch):
    import app as A
    monkeypatch.delenv("MUSIC_USERS", raising=False)
    monkeypatch.setattr(A, "_is_guest", lambda uid: int(uid == 7))
    assert music._allowed(1, "member")
    assert music._allowed(7, "stranger")
    monkeypatch.setenv("MUSIC_USERS", "@everyone")
    assert music._allowed(7, "stranger")
    monkeypatch.setenv("MUSIC_USERS", "@members")
    assert music._allowed(1, "member")
    assert not music._allowed(7, "stranger")
    monkeypatch.setenv("MUSIC_USERS", "@members,stranger")
    assert music._allowed(7, "stranger")
    monkeypatch.setenv("MUSIC_USERS", "")
    assert not music._allowed(1, "member")


OTHER = {"X-Think-Tank-User": "other"}


def test_songs_on_a_shared_post_can_be_downloaded_by_its_viewers(cl, monkeypatch):
    monkeypatch.setenv("MUSIC_USERS", "@members")
    monkeypatch.setattr(music, "_fetch", fake_fetch)
    # Not shared yet: someone else's note is invisible.
    assert cl.get("/ideas/50/music", headers=OTHER).status_code == 404
    assert cl.post("/ideas/50/music", json={"key": KEY}, headers=OTHER).status_code == 404
    sql("INSERT INTO shared_feed (idea_id, user_id, shared_at) VALUES (50, 1, '2026-01-01 10:00:00')")
    status = cl.get("/ideas/50/music", headers=OTHER).get_json()
    assert status["enabled"] and status["can_remove"] is False
    assert cl.get("/ideas/50/music", headers=ME).get_json()["can_remove"] is True
    assert cl.post("/ideas/50/music", json={"key": KEY}, headers=OTHER).status_code == 202
    for _ in range(200):
        tracks = cl.get("/ideas/50/music", headers=OTHER).get_json()["tracks"]
        if any(t["status"] == "ready" for t in tracks):
            break
        time.sleep(0.02)
    else:
        raise AssertionError(tracks)
    # Stored with the post's author, attached to the post, counted for the downloader.
    (filename,) = sql("SELECT filename FROM idea_media WHERE idea_id = 50")[0]
    assert filename.startswith("me/50_")
    assert sql("SELECT user_id, completed FROM music_quota_usage") == [(2, 1)]
    assert cl.get(f"/uploads/{filename}", headers=ME).status_code == 200
    # Only the author can remove it.
    assert cl.delete("/ideas/50/music", json={"key": KEY}, headers=OTHER).status_code == 404


def test_guests_cannot_reach_members_shared_songs(cl, monkeypatch):
    monkeypatch.setenv("MUSIC_USERS", "@members,other")
    sql("INSERT INTO shared_feed (idea_id, user_id, shared_at) VALUES (50, 1, '2026-01-01 10:00:00')")
    sql("INSERT INTO google_accounts (user_id, google_sub, email, linked_at, guest) VALUES (2, 's', 'g@x', 'now', 1)")
    assert cl.get("/ideas/50/music", headers=OTHER).status_code == 404
    assert cl.post("/ideas/50/music", json={"key": KEY}, headers=OTHER).status_code == 404
