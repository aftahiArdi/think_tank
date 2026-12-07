"""Album covers on any audio attachment (covers.py): set, change and remove by the
note's owner, shown in the note and on its public page, cleaned up with the note."""
import io
import os

import pytest
from PIL import Image

import music
from test_google_auth import cl as base_cl  # noqa: F401 (fixture)
from test_music import ME, cl as music_cl, sql, upload  # noqa: F401 (fixtures)

OTHER = {"X-Think-Tank-User": "other"}
P = {"X-Think-Tank-Public": "1"}


@pytest.fixture
def cl(music_cl):  # noqa: F811
    return music_cl


def png(colour=(200, 40, 40), size=(900, 500)):
    out = io.BytesIO()
    Image.new("RGB", size, colour).save(out, "PNG")
    return out.getvalue()


def put_cover(cl, media_id, data=None, headers=ME, name="cover.png"):
    return cl.put(f"/media/{media_id}/cover", data={"image": (io.BytesIO(data or png()), name)},
                  content_type="multipart/form-data", headers=headers)


def audio(cl, filename="demo.m4a"):
    res = upload(cl, filename, "audio/mp4")
    assert res.status_code == 201, res.get_json()
    return res.get_json()


def note_media(cl):
    return cl.get("/ideas/50", headers=ME).get_json()["media"]


def served(cl, url, headers=ME):
    return cl.get(url.replace("/api/flask", ""), headers=headers)


def test_owner_sets_a_cover_and_it_shows_in_the_note(cl):
    m = audio(cl)
    res = put_cover(cl, m["id"])
    assert res.status_code == 200, res.get_json()
    item = note_media(cl)[0]
    assert item["cover"].startswith("/api/flask/music/cover/") and "?v=" in item["cover"]
    assert item["cover_palette"] and item["cover_palette"][0].startswith("#")
    img = served(cl, item["cover"])
    assert img.status_code == 200 and img.mimetype == "image/jpeg"
    with Image.open(io.BytesIO(img.data)) as im:
        assert im.size == (600, 600)


def test_audio_without_a_cover_has_none(cl):
    audio(cl)
    item = note_media(cl)[0]
    assert item.get("cover") is None


def test_changing_the_cover_changes_its_address(cl):
    m = audio(cl)
    put_cover(cl, m["id"], png((200, 40, 40)))
    first = note_media(cl)[0]["cover"]
    os.utime(music._cover_path(m["filename"]), (1, 1))  # same second as the first write otherwise
    put_cover(cl, m["id"], png((20, 40, 220)))
    second = note_media(cl)[0]["cover"]
    assert first != second


def test_remove_cover(cl):
    m = audio(cl)
    put_cover(cl, m["id"])
    url = note_media(cl)[0]["cover"]
    assert cl.delete(f"/media/{m['id']}/cover", headers=ME).status_code == 200
    assert note_media(cl)[0].get("cover") is None
    assert served(cl, url).status_code == 404


def test_only_the_owner_can_change_a_cover(cl):
    m = audio(cl)
    assert put_cover(cl, m["id"], headers=OTHER).status_code == 404
    put_cover(cl, m["id"])
    assert cl.delete(f"/media/{m['id']}/cover", headers=OTHER).status_code == 404
    assert note_media(cl)[0]["cover"]


def test_only_audio_gets_a_cover(cl):
    res = upload(cl, "photo.png", "image/png", png())
    assert put_cover(cl, res.get_json()["id"]).status_code == 400


def test_the_cover_must_be_an_image(cl):
    m = audio(cl)
    assert put_cover(cl, m["id"], b"not an image", name="x.png").status_code == 400
    assert cl.put(f"/media/{m['id']}/cover", headers=ME).status_code == 400  # nothing sent
    assert note_media(cl)[0].get("cover") is None


def test_a_custom_cover_replaces_a_songs_automatic_one_until_removed(cl):
    sql("INSERT INTO idea_media (idea_id, filename, original_name, media_type, file_size, created_at) "
        "VALUES (50, 'me/Artist - Song.yt-abcdefghijk.mp3', 'Artist - Song.mp3', 'audio', 3, 'now')")
    os.makedirs("uploads/me", exist_ok=True)
    open("uploads/me/Artist - Song.yt-abcdefghijk.mp3", "wb").write(b"x")
    auto, _ = music._square_cover(png((10, 200, 10)))
    music._write_cover("me/Artist - Song.yt-abcdefghijk.mp3", auto)
    media_id = sql("SELECT id FROM idea_media")[0][0]
    assert put_cover(cl, media_id, png((200, 10, 10))).status_code == 200
    custom = served(cl, note_media(cl)[0]["cover"]).data
    assert custom != auto
    assert cl.delete(f"/media/{media_id}/cover", headers=ME).status_code == 200
    assert served(cl, note_media(cl)[0]["cover"]).data == auto  # the automatic one is back
    assert note_media(cl)[0].get("cover_palette") is None


def test_public_page_shows_the_cover_of_any_audio(cl):
    m = audio(cl)
    put_cover(cl, m["id"])
    token = cl.post("/ideas/50/public-link", headers=ME).get_json()["link"]["token"]
    item = cl.get(f"/public/{token}", headers=P).get_json()["media"][0]
    assert item["kind"] == "voice" and item["cover"] is True
    pic = cl.get(f"/public/{token}/cover/{item['id']}", headers=P)
    assert pic.status_code == 200 and pic.mimetype == "image/jpeg"


def test_deleting_the_note_removes_its_covers(cl):
    m = audio(cl)
    put_cover(cl, m["id"])
    assert os.path.isfile(music._cover_path(m["filename"]))
    assert cl.delete("/ideas/50", headers=ME).status_code == 200
    leftovers = [f for root in ("uploads/.covers", "uploads/.covers-original")
                 for _, _, files in os.walk(root) for f in files]
    assert leftovers == []


def test_library_lists_the_cover(cl):
    m = audio(cl)
    put_cover(cl, m["id"])
    item = cl.get("/library?type=audio", headers=ME).get_json()["items"][0]
    assert item["cover"] == note_media(cl)[0]["cover"]
