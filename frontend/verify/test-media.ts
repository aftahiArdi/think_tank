import { test } from "node:test";
import assert from "node:assert/strict";
import { attachmentKind, displayName, extendedQueue, fileExtension, formatBytes, hasMusicPlaylist, isVoiceMemo, musicKeys, trackInfo, mediaName, uniqueAttachments } from "../lib/media";

test("one attachment per linked song per note, with MP3 preferred", () => {
  const audio = (filename: string, idea_id: number) => ({ filename, media_type: "audio", idea_id });
  const old = audio("Song.yt-dQw4w9WgXcQ.m4a", 1);
  const preferred = audio("Song.yt-dQw4w9WgXcQ.mp3", 1);
  const differentNote = audio("Song.yt-dQw4w9WgXcQ.m4a", 2);
  const recording = audio("voice-memo.m4a", 1);
  assert.deepEqual(uniqueAttachments([old, recording, preferred, differentNote]), [preferred, recording, differentNote]);
});

test("detects YouTube Music and Spotify playlists on their own hosts", () => {
  assert.equal(hasMusicPlaylist("https://music.youtube.com/playlist?list=OLAK5uy_syntheticAlbumExample&si=test"), true);
  assert.equal(hasMusicPlaylist("https://open.spotify.com/intl-en/playlist/4cOdK2wGLETKBW3PvgPWqT?si=test"), true);
  assert.equal(hasMusicPlaylist("https://youtube.com.example/playlist?list=OLAK5uy_syntheticAlbumExample"), false);
  assert.equal(hasMusicPlaylist("https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=OLAK5uy_syntheticAlbumExample"), false);
});

test("songs downloaded from a link read as artist and title", () => {
  assert.deepEqual(trackInfo("aardi/50_The_Band_-_Song__Name___Live.yt-dQw4w9WgXcQ.mp3"), {
    title: "Song Name Live", artist: "The Band", key: "yt:dQw4w9WgXcQ",
  });
  assert.deepEqual(trackInfo("aardi/7_Rick_Astley_-_Never_Gonna_Give_You_Up.sp-4cOdK2wGLETKBW3PvgPWqT.m4a"), {
    title: "Never Gonna Give You Up", artist: "Rick Astley", key: "sp:4cOdK2wGLETKBW3PvgPWqT",
  });
});

test("uploaded mixes keep their own name, without the extension", () => {
  assert.deepEqual(trackInfo("aardi/12_final_mix_v3.wav"), { title: "final mix v3", artist: null, key: null });
  assert.deepEqual(trackInfo("aardi/12_beat-2026.mp3"), { title: "beat-2026", artist: null, key: null });
});

test("voice memos are told apart from music", () => {
  assert.equal(isVoiceMemo({ filename: "aardi/1532_voice-memo.m4a", media_type: "audio" }), true);
  assert.equal(isVoiceMemo({ filename: "aardi/1_voice-memo.webm", media_type: "audio" }), true);
  assert.equal(isVoiceMemo({ filename: "aardi/12_final_mix.wav", media_type: "audio" }), false);
  assert.equal(isVoiceMemo({ filename: "aardi/1_voice-memo.m4a", media_type: "image" }), false);
});

test("file names lose the storage prefix", () => {
  assert.equal(displayName("aardi/1307_Lecture_notes.pdf"), "Lecture notes.pdf");
  assert.equal(displayName("no_prefix.md"), "no prefix.md");
  assert.equal(fileExtension("aardi/1_a.tar.GZ"), "gz");
  assert.equal(fileExtension("aardi/1_README"), "");
});

test("YouTube, YouTube Music and Spotify track links are songs", () => {
  const text = [
    "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT?si=x",
    "https://music.youtube.com/watch?v=dQw4w9WgXcQ&si=y",
    "https://www.youtube.com/watch?v=aaaaaaaaaaa",
    "https://youtu.be/bbbbbbbbbbb?si=z",
    "https://youtu.be.evil.com/ccccccccccc",
    "https://www.youtube.com/@channel",
    "https://open.spotify.com/album/4cOdK2wGLETKBW3PvgPWqT",
    "https://music.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://open.spotify.com/intl-de/track/1111111111111111111111",
  ].join(" ");
  assert.deepEqual(musicKeys(text), [
    "sp:4cOdK2wGLETKBW3PvgPWqT", "yt:dQw4w9WgXcQ", "yt:aaaaaaaaaaa", "yt:bbbbbbbbbbb",
    "sp:1111111111111111111111",
  ]);
  assert.deepEqual(musicKeys(""), []);
});

test("what the capture sheet accepts, and as what", () => {
  const f = (name: string, type = "") => ({ name, type });
  assert.equal(attachmentKind(f("a.jpg", "image/jpeg")), "image");
  assert.equal(attachmentKind(f("IMG_1.HEIC")), "image");
  assert.equal(attachmentKind(f("clip.mov", "video/quicktime")), "video");
  assert.equal(attachmentKind(f("mix.wav", "audio/wav")), "audio");
  assert.equal(attachmentKind(f("mix.flac")), "audio");
  assert.equal(attachmentKind(f("song.m4a")), "audio");
  assert.equal(attachmentKind(f("paper.pdf", "application/pdf")), "file");
  assert.equal(attachmentKind(f("notes.md")), "file");
  assert.equal(attachmentKind(f("stems.zip", "application/zip")), "file");
  // A document is a document whatever type the browser claims.
  assert.equal(attachmentKind(f("trick.pdf", "image/svg+xml")), "file");
  assert.equal(attachmentKind(f("page.html", "text/html")), null);
  assert.equal(attachmentKind(f("run.exe")), null);
  assert.equal(attachmentKind(f("README")), null);
});

test("sizes read like Finder", () => {
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(2048), "2 KB");
  assert.equal(formatBytes(3_456_789), "3.5 MB");
  assert.equal(formatBytes(1_234_567_890), "1.23 GB");
});

import { skipTarget } from "../lib/media";

test("previous restarts the song once it has played a moment", () => {
  assert.deepEqual(skipTarget("prev", 1, 3, 12), { index: 1, restart: true });
  assert.deepEqual(skipTarget("prev", 1, 3, 1.5), { index: 0, restart: true });
  assert.deepEqual(skipTarget("prev", 0, 3, 1), { index: 0, restart: true });
});

test("next moves on, and stops after the last song", () => {
  assert.deepEqual(skipTarget("next", 0, 3, 40), { index: 1, restart: true });
  assert.equal(skipTarget("next", 2, 3, 40), null);
});

test("a queue grows when more of the same list loads", () => {
  const t = (...s: string[]) => s.map((src) => ({ src }));
  assert.deepEqual(extendedQueue(t("a", "b"), t("a", "b", "c")), t("a", "b", "c"));
  assert.equal(extendedQueue(t("x"), t("a", "b", "c")), null);        // another queue
  assert.equal(extendedQueue(t("b"), t("a", "b", "c")), null);        // not from the start
  assert.equal(extendedQueue(t("a", "b"), t("a", "b")), null);        // nothing new
  assert.equal(extendedQueue([], t("a")), null);
});

test("names come from the URL when the server sends no filename (the feed crash)", () => {
  const m = { id: 586, media_type: "audio", file_size: 1, url: "/api/flask/uploads/aardi/3100_demo5.m4a" };
  assert.equal(mediaName(m), "/api/flask/uploads/aardi/3100_demo5.m4a");
  assert.equal(trackInfo(mediaName(m)).title, "demo5");
  assert.equal(displayName(mediaName({ url: "/api/flask/uploads/aardi/12_Lecture_notes.pdf" })), "Lecture notes.pdf");
  assert.equal(isVoiceMemo({ media_type: "audio", url: "/api/flask/uploads/a/9_voice-memo.m4a" }), true);
});

test("name helpers never throw on missing data", () => {
  assert.equal(trackInfo(undefined).title, "Untitled");
  assert.equal(displayName(undefined), "");
  assert.equal(fileExtension(undefined), "");
  assert.equal(mediaName({}), "");
  assert.equal(isVoiceMemo({ media_type: "audio" }), false);
});
