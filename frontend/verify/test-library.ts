import { test } from "node:test";
import assert from "node:assert/strict";
import { LIBRARY_TYPES, audioQueue, defaultView, libraryUrl, readView, searchPlaceholder, songFor, toTrack, type MediaItem } from "../lib/library";

test("chips are in order, audio first", () => {
  assert.deepEqual(LIBRARY_TYPES.map((t) => t.label), ["Audio", "YouTube", "Spotify", "Links", "Video", "Images", "Files"]);
  assert.equal(LIBRARY_TYPES[0].key, "audio");
});

test("search text and cursor are encoded", () => {
  const url = new URL(libraryUrl("links", "a&b %", "2026-12-01 10:00:00|5"), "http://x");
  assert.equal(url.pathname, "/api/flask/library");
  assert.deepEqual(Object.fromEntries(url.searchParams), { type: "links", q: "a&b %", before: "2026-12-01 10:00:00|5" });
  assert.equal(libraryUrl("audio", "  "), "/api/flask/library?type=audio");
});

const item = (filename: string): MediaItem => ({
  kind: "media", id: 1, idea_id: 5, filename, original_name: "x", media_type: "audio",
  file_size: 3, timestamp: "t", snippet: "", url: `/api/flask/uploads/${filename}`,
});

test("a downloaded song has artist, title and cover", () => {
  const t = toTrack(item("aardi/5_Queen_-_Bohemian.yt-abc.m4a"));
  assert.deepEqual([t.artist, t.title, t.ideaId, t.src], ["Queen", "Bohemian", 5, "/api/flask/uploads/aardi/5_Queen_-_Bohemian.yt-abc.m4a"]);
  assert.equal(t.artwork, "/api/flask/music/cover/aardi/5_Queen_-_Bohemian.yt-abc.m4a");
});

test("an uploaded mix has no cover", () => {
  assert.equal(toTrack(item("aardi/6_my_mix.m4a")).artwork, null);
});

test("voice memos stay out of the play-through queue", () => {
  const song = item("aardi/5_one.m4a"), memo = item("aardi/6_voice-memo.m4a"), other = item("aardi/7_two.m4a");
  const all = [song, memo, other];
  assert.deepEqual(audioQueue(all, song).map((t) => t.src), [song.url, other.url]);
  assert.deepEqual(audioQueue(all, memo).map((t) => t.src), [memo.url]);
});

test("a voice memo is named by its date", () => {
  const t = toTrack({ ...item("aardi/6_voice-memo.m4a"), timestamp: "2026-12-01 10:00:00" });
  assert.deepEqual([t.title, t.artist], ["Voice memo", "2026-12-01"]);
});

test("pictures and video open as icons, the rest as a list", () => {
  assert.deepEqual(LIBRARY_TYPES.map((t) => defaultView(t.key)), ["list", "list", "list", "list", "grid", "grid", "list"]);
  assert.equal(readView("audio", '{"audio":"grid"}'), "grid");
  assert.equal(readView("image", '{"audio":"grid"}'), "grid");
  assert.equal(readView("audio", "junk"), "list");
  assert.equal(readView("audio", "null"), "list");
});

test("search placeholder keeps brand capitals", () => {
  assert.deepEqual(["audio", "youtube", "spotify"].map((t) => searchPlaceholder(t as "audio")), ["Search audio", "Search YouTube", "Search Spotify"]);
});

test("a link finds its own downloaded song", () => {
  const audio = [{ filename: "aardi/5_A_-_B.yt-abcdefghijk.m4a" }, { filename: "aardi/5_mine.m4a" }];
  assert.equal(songFor("https://youtu.be/abcdefghijk", audio), audio[0]);
  assert.equal(songFor("https://youtu.be/zzzzzzzzzzz", audio), null);
  assert.equal(songFor("https://example.com", audio), null);
});

test("a cover the owner picked is the track's artwork, with its colours", () => {
  const t = toTrack({ ...item("aardi/6_my_mix.m4a"), cover: "/api/flask/music/cover/aardi/6_my_mix.m4a?v=1", cover_palette: ["#aa3311"] });
  assert.equal(t.artwork, "/api/flask/music/cover/aardi/6_my_mix.m4a?v=1");
  assert.deepEqual(t.palette, ["#aa3311"]);
  const song = toTrack({ ...item("aardi/5_Queen_-_Bohemian.yt-abc.m4a"), cover: "/picked?v=2" });
  assert.equal(song.artwork, "/picked?v=2");
});
