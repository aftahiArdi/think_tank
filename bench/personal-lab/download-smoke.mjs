import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { chromium } = createRequire(import.meta.url)(process.env.TT_LAB_PLAYWRIGHT);

const origin = process.env.TT_SECURITY_ORIGIN;
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const auth = { authorization: `Bearer ${process.env.TT_SECURITY_TOKEN}` };
const json = { "content-type": "application/json" };
const capture = await fetch(origin + "/api/flask/ideas", {
  method: "POST", headers: { ...auth, ...json }, body: JSON.stringify({content: "Synthetic Shortcut capture https://youtu.be/dQw4w9WgXcQ"}),
});
assert.equal(capture.status, 201, await capture.clone().text());
const noteID = (await capture.json()).id;
const form = new FormData();
form.append("idea_id", String(noteID));
form.append("file", new Blob([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDZkAAAAASUVORK5CYII=", "base64")], { type: "image/png" }), "capture.png");
const attachment = await fetch(origin + "/api/flask/upload", { method: "POST", headers: auth, body: form });
assert.equal(attachment.status, 201, await attachment.clone().text());
const { filename } = await attachment.json();
const thumb = "/api/flask/uploads/thumb/240/" + filename;
assert.equal((await fetch(origin + "/api/flask/ideas", {headers: auth})).status, 401);

const browser = await chromium.launch({ executablePath: process.env.TT_LAB_BROWSER });
try {
  const context = await browser.newContext();
  const independentlySignedIn = await browser.newContext();
  async function login(browserContext, username) {
    const res = await browserContext.request.post(origin + "/api/auth", {
      data: { username, password: "synthetic-local-lab" },
    });
    assert.equal(res.status(), 200, await res.text());
  }
  await login(context, "collector");
  const page = await context.newPage();
  await page.goto(origin + "/");
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  async function getThumb() {
    return await page.evaluate(async url => {
      const res = await fetch(url);
      return { status: res.status, cache: res.headers.get("cache-control") };
    }, thumb);
  }
  assert.deepEqual(await getThumb(), { status: 200, cache: "private, no-store" });
  const created = await context.request.post(origin + "/api/flask/ideas", {
    data: { content: "Standard cookie capture" },
  });
  assert.equal(created.status(), 201);
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (typeof input !== "string" || !input.endsWith("_capture.png") || init?.cache !== "no-store") {
        return original(input, init);
      }
      const body = new ReadableStream({
        start(controller) {
          setTimeout(() => controller.enqueue(new Uint8Array(50)), 200);
          setTimeout(() => { controller.enqueue(new Uint8Array(50)); controller.close(); }, 1400);
        },
      });
      return Promise.resolve(new Response(body, { headers: { "Content-Length": "100", "Content-Type": "image/png" } }));
    };
  });
  await page.goto(origin + "/ideas/" + noteID);
  const format = page.getByRole("combobox", { name: "YouTube audio format" });
  assert.equal(await format.inputValue(), "mp3");
  assert.deepEqual(await format.locator("option").allTextContents(), ["MP3", "M4A"]);
  await page.getByRole("button", { name: "Download MP3", exact: true }).click();
  const musicProgress = page.getByRole("progressbar", { name: "YouTube audio download progress" });
  await page.getByText("Finding the song…", { exact: true }).waitFor();
  assert.equal(await musicProgress.getAttribute("aria-valuenow"), null);
  await page.locator('[aria-valuenow="42"][aria-label="YouTube audio download progress"]').waitFor();
  await page.getByText("Saving to this note…", { exact: true }).waitFor();
  await page.getByText("Synthetic lab song", { exact: true }).first().waitFor();
  await page.reload();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save", exact: true }).last().click();
  await page.locator('[aria-valuenow="50"][aria-label="Save download progress"]').waitFor();
  await download;
  console.log("PASS: visible song stages and percentages, and attachment progress during a streamed download.");

  for (const playlist of [
    {
      source: "YouTube",
      url: "https://music.youtube.com/playlist?list=OLAK5uy_syntheticAlbumExample&si=fixture",
      title: "Synthetic playlist",
      tracks: ["First playlist track", "Second playlist track"],
    },
    {
      source: "Spotify",
      url: "https://open.spotify.com/intl-en/playlist/CCCCCCCCCCCCCCCCCCCCCC?si=fixture",
      title: "Synthetic Spotify playlist",
      tracks: ["First Spotify track", "Second Spotify track"],
    },
  ]) {
    const note = await context.request.post(origin + "/api/flask/ideas", {
      data: { content: playlist.url },
    });
    assert.equal(note.status(), 201);
    const { id } = await note.json();
    await page.goto(origin + "/ideas/" + id);
    await page.getByRole("button", { name: "Load tracks" }).click();
    await page.getByText(playlist.title, { exact: true }).waitFor();
    for (const title of playlist.tracks) {
      await page.getByText(title, { exact: true }).waitFor();
    }
    await page.waitForFunction(() => [...document.images].some(img =>
      img.src.includes("playlist-artwork") && !img.src.includes("&track=") && img.naturalWidth > 0));
    if (playlist.source === "Spotify") {
      await page.waitForFunction(() => [...document.images].some(img =>
        img.src.includes("playlist-artwork") && img.src.includes("&track=") && img.naturalWidth > 0));
    }
    await page.getByRole("button", { name: "Download all MP3", exact: true }).click();
    await page.getByRole("progressbar", { name: "Playlist download progress" }).waitFor();
    const zip = page.waitForEvent("download");
    await page.getByRole("link", { name: "Save all", exact: true }).click();
    assert.match((await zip).suggestedFilename(), /\.zip$/);
    const status = await context.request.get(origin + "/api/flask/ideas/" + id + "/music");
    assert.equal(status.status(), 200);
    const { tracks } = await status.json();
    const saved = tracks.filter(track => track.status === "ready");
    assert.equal(saved.length, playlist.tracks.length);
    assert(saved.every(track => track.format === "mp3"));
    if (playlist.source === "Spotify") {
      assert.deepEqual(saved.map(track => track.title).sort(), [...playlist.tracks].sort());
      for (const track of saved) {
        assert.match(track.artwork, /^\/api\/flask\/music\/cover\//);
        const cover = await context.request.get(origin + track.artwork);
        assert.equal(cover.status(), 200);
        assert.equal(cover.headers()["content-type"], "image/jpeg");
      }
    }
    await page.goto(origin + "/");
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByRole("tab", { name: playlist.source, exact: true }).click();
    await page.getByRole("link", { name: "Open " + playlist.title, exact: true }).click();
    await page.getByRole("heading", { name: playlist.title }).waitFor();
    await page.getByRole("button", { name: "Play saved tracks" }).click();
    await page.getByRole("button", { name: "Open player" }).waitFor();
    console.log(`PASS: ${playlist.source} playlist covers, MP3 download progress, Save all ZIP and Library playback.`);
  }

  const legacy = await context.request.post(origin + "/api/flask/ideas", {
    data: { content: "https://youtu.be/dQw4w9WgXcQ" },
  });
  assert.equal(legacy.status(), 201);
  const legacyId = (await legacy.json()).id;
  await page.goto(origin + "/ideas/" + legacyId);
  await page.getByRole("combobox", { name: "YouTube audio format" }).selectOption("m4a");
  await page.getByRole("button", { name: "Download M4A", exact: true }).click();
  const saveMp3 = page.getByRole("button", { name: "Save MP3", exact: true });
  await saveMp3.waitFor();
  const exported = page.waitForEvent("download");
  await saveMp3.click();
  assert.match((await exported).suggestedFilename(), /\.mp3$/);
  const previous = await context.request.post(origin + "/api/flask/upload", {
    multipart: {
      idea_id: String(legacyId),
      file: {
        name: "Synthetic_lab_song.yt-dQw4w9WgXcQ.mp3",
        mimeType: "audio/mpeg",
        buffer: Buffer.from("old MP3 attachment fixture"),
      },
    },
  });
  assert.equal(previous.status(), 201);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await saveMp3.waitFor();
  assert.equal(await saveMp3.count(), 1);
  assert.equal(await page.getByRole("button", { name: "Save all", exact: true }).count(), 0);
  assert.equal(await page.getByRole("button", { name: /^Download (MP3|M4A)$/ }).count(), 0);
  const bounds = await saveMp3.boundingBox();
  assert(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390);
  console.log("PASS: a legacy M4A exports as MP3, and duplicate formats show one Save MP3 action on a narrow screen.");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Remove download", exact: true }).click();
  await saveMp3.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Download MP3", exact: true }).waitFor();
  const keptNote = await context.request.get(origin + "/api/flask/ideas/" + legacyId);
  assert.equal(keptNote.status(), 200);
  assert.equal((await keptNote.json()).content, "https://youtu.be/dQw4w9WgXcQ");
  console.log("PASS: removing the saved song preserves its note and source link.");

  const share = origin + "/api/flask/feed/share/" + noteID;
  assert.equal((await context.request.post(share)).status(), 201);
  await login(independentlySignedIn, "collector");
  await login(context, "reader");
  assert.deepEqual(await getThumb(), { status: 200, cache: "private, no-store" });
  assert.equal((await independentlySignedIn.request.delete(share)).status(), 200);
  const admin = await independentlySignedIn.newPage();
  await admin.goto(origin + "/admin");
  const publications = admin.getByText("Ideas published today", { exact: true }).locator("..");
  assert.equal(await publications.locator("dd").first().textContent(), "1");
  assert.equal(await publications.locator("dd").last().textContent(), "0 currently shared to the feed");
  await admin.close();
  assert.deepEqual(await getThumb(), { status: 404, cache: "private, no-store" });
  assert.equal((await context.request.get(origin + "/api/flask/list_todos")).status(), 404);
  await login(context, "collector");
  assert.deepEqual(await getThumb(), { status: 200, cache: "private, no-store" });
  await login(context, "reader");
  assert.deepEqual(await getThumb(), { status: 404, cache: "private, no-store" });
  assert.equal(await page.evaluate(async () => (await caches.keys()).includes("tt-thumbs-v1")), false);
  console.log("PASS: scoped capture and upload, signed-in capture, permission revocation, account switching, and private media cache controls.");
  await login(context, "collector");

  function wav(seconds) {
    const rate = 8000;
    const size = Math.round(seconds * rate);
    const data = Buffer.alloc(44 + size, 128);
    data.write("RIFF", 0);
    data.writeUInt32LE(36 + size, 4);
    data.write("WAVEfmt ", 8);
    data.writeUInt32LE(16, 16);
    data.writeUInt16LE(1, 20);
    data.writeUInt16LE(1, 22);
    data.writeUInt32LE(rate, 24);
    data.writeUInt32LE(rate, 28);
    data.writeUInt16LE(1, 32);
    data.writeUInt16LE(8, 34);
    data.write("data", 36);
    data.writeUInt32LE(size, 40);
    return data;
  }

  const audioNote = await context.request.post(origin + "/api/flask/ideas", {
    data: { content: "Synthetic audio resume fixtures" },
  });
  assert.equal(audioNote.status(), 201);
  const audioID = (await audioNote.json()).id;
  for (const [name, seconds] of [["Long_listening.wav", 120], ["voice-memo.wav", 1.8]]) {
    const savedAudio = await context.request.post(origin + "/api/flask/upload", {
      multipart: { idea_id: String(audioID), file: { name, mimeType: "audio/wav", buffer: wav(seconds) } },
    });
    assert.equal(savedAudio.status(), 201);
  }

  await context.addInitScript(() => {
    const BrowserAudio = window.Audio;
    window.Audio = class extends BrowserAudio {
      constructor(...args) {
        super(...args);
        window.labMusicAudio = this;
      }
    };
  });
  const audioPage = origin + "/ideas/" + audioID;
  await page.goto(audioPage);
  await page.getByText("Long listening", { exact: true }).click();
  await page.waitForFunction(() => window.labMusicAudio?.readyState >= 1);
  await page.evaluate(() => {
    const a = window.labMusicAudio;
    a.pause();
    a.currentTime = 73.5;
  });
  await page.waitForFunction(() => {
    const a = window.labMusicAudio;
    return !a.seeking && Object.keys(localStorage).some(key =>
      key.startsWith("tt-audio-position:collector:") && Number(localStorage.getItem(key)) === 73.5);
  });
  const memo = page.locator("audio");
  await memo.evaluate(a => {
    if (a.readyState > 0) a.currentTime = 0.65;
    else a.addEventListener("loadedmetadata", () => { a.currentTime = 0.65; }, { once: true });
  });
  await page.waitForFunction(() => {
    const a = document.querySelector("audio");
    return a && !a.seeking && Math.abs(a.currentTime - 0.65) < 0.05;
  });
  await page.close();
  const reopened = await context.newPage();
  await reopened.goto(audioPage);
  await reopened.waitForFunction(() => {
    const a = document.querySelector("audio");
    return a && !a.seeking && Math.abs(a.currentTime - 0.65) < 0.05;
  });
  await reopened.getByText("Long listening", { exact: true }).click();
  await reopened.waitForFunction(() =>
    window.labMusicAudio?.currentTime >= 73.4 && window.labMusicAudio.currentTime < 76);
  await reopened.getByRole("button", { name: "Play voice memo" }).click();
  await reopened.waitForFunction(() => document.querySelector("audio")?.ended);
  await reopened.reload();
  await reopened.waitForFunction(() => {
    const a = document.querySelector("audio");
    return a?.readyState >= 1 && a.currentTime === 0;
  });
  console.log("PASS: playback resumes for a two-minute track and a sub-two-second voice memo, and a finished memo restarts.");

} finally {
  await browser.close();
}
