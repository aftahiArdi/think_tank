import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {delay, stats, token} from "./common.mjs";

const {chromium} = createRequire(import.meta.url)(process.env.TT_LAB_PLAYWRIGHT);
const origin = process.argv[2];
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const browser = await chromium.launch({executablePath: process.env.TT_LAB_BROWSER});
const samples = {};
async function measure(name, action) {
  const start = performance.now();
  await action();
  (samples[name] ??= []).push(performance.now() - start);
}
async function contextFor(id) {
  const context = await browser.newContext({
    viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true,
    deviceScaleFactor: 2, reducedMotion: "reduce", timezoneId: "America/Vancouver",
  });
  await context.addCookies([
    {name: "think_tank_auth", value: token(id), url: origin},
    {name: "think_tank_user", value: "demo" + id, url: origin},
  ]);
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "standalone", {value: true});
    sessionStorage.setItem("tt-intro", "1");
  });
  return context;
}
function nav(page, label) {
  return page.locator("nav").getByRole("button", {name: label, exact: true});
}
async function openEditor(page) {
  await nav(page, "New idea").click();
  await page.getByRole("button", {name: "Save Idea", exact: true}).waitFor();
  const input = page.locator("textarea:visible").first();
  await input.waitFor();
  return input;
}
async function personal(page, id, suffix) {
  const label = "Synthetic lab thought " + id + " " + suffix;
  let starredRequests = 0;
  let searchRequests = 0;
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/flask/feed/starred") starredRequests++;
    if (path === "/api/flask/ideas/search") searchRequests++;
  });
  await measure("home ready to capture", async () => {
    await page.goto(origin + "/", {waitUntil: "commit"});
    await nav(page, "New idea").waitFor();
    await nav(page, "New idea").click({trial: true});
  });
  let input;
  await measure("tap capture to editor", async () => { input = await openEditor(page); });
  await input.fill(label);
  await measure("tap save to note visible", async () => {
    await page.getByRole("button", {name: "Save Idea", exact: true}).click();
    await page.getByText(label, {exact: true}).first().waitFor();
  });
  (samples["shared-starred requests before search"] ??= []).push(starredRequests);
  await nav(page, "Search").click();
  const search = page.getByPlaceholder("Search ideas...");
  await measure("personal search to results", async () => {
    await search.fill("Moonlight");
    await page.getByText(/Moonlight walk/).first().waitFor();
  });
  await search.fill("");
  await delay(200);
  const beforeTyping = searchRequests;
  await search.pressSequentially("Moonlight", {delay: 110});
  await delay(330);
  (samples["search API requests for one typed query"] ??= []).push(searchRequests - beforeTyping);
  await measure("warm home ready to capture", async () => {
    await page.goto(origin + "/", {waitUntil: "commit"});
    await nav(page, "New idea").click({trial: true});
  });
}
try {
  for (let n = 0; n < 5; n++) {
    const id = n + 1;
    const context = await contextFor(id);
    const page = await context.newPage();
    await personal(page, id, Date.now());
    await context.close();
  }

  for (const [name, values] of Object.entries(samples)) console.log(JSON.stringify({name, distribution:stats(values)}));
  if (process.env.TT_LAB_SKIP_OFFLINE === "1") process.exitCode = 0;
  else {
  const context = await contextFor(10);
  const page = await context.newPage();
  await page.goto(origin + "/");
  await page.waitForFunction(async () => {
    const stored = await (await caches.open("tt-shell-v1")).match("/");
    return !!navigator.serviceWorker.controller && !!stored;
  }, undefined, {timeout: 12_000});
  const label = "Offline thought " + Date.now();
  await context.setOffline(true);
  const editor = await openEditor(page);
  await editor.fill(label);
  await page.getByRole("button", {name: "Save Idea", exact: true}).click();
  await page.getByText(label, {exact: true}).first().waitFor();
  await page.close();

  const reopened = await context.newPage();
  await reopened.goto(origin + "/");
  await reopened.getByText(label, {exact: true}).first().waitFor();
  await context.setOffline(false);
  await reopened.reload();
  let count = 0;
  for (let attempt = 0; attempt < 20 && count !== 1; attempt++) {
    const response = await context.request.get(origin + "/api/flask/ideas?limit=25");
    assert.equal(response.status(), 200);
    const feed = await response.json();
    count = feed.ideas.filter(note => note.content === label).length;
    if (count !== 1) await delay(300);
  }
  assert.equal(count, 1);
  console.log("Offline capture survived closing and reopening, then synced exactly once.");
  }
} finally {
  await browser.close();
}
