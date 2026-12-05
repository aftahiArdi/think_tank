// Runs public/sw.js against a fake browser, to pin what a phone sees while the
// app restarts: never a proxy's error page, and nothing broken gets saved.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function worker(answers) {
  const handlers = {}, stores = new Map(), calls = [];
  const store = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name);
    return { match: async (r) => m.get(r.url ?? r)?.clone(), put: async (r, res) => void m.set(r.url ?? r, res) };
  };
  const reply = (status) => {
    const res = new Response(status === 200 ? "ok" : "bad gateway", { status });
    Object.defineProperty(res, "type", { value: "basic" });
    res.clone = () => reply(status);
    return res;
  };
  vm.runInNewContext(fs.readFileSync("public/sw.js", "utf8"), {
    self: { addEventListener: (n, f) => (handlers[n] = f), skipWaiting() {} },
    caches: { open: async (n) => store(n), keys: async () => [...stores.keys()], delete: async (n) => stores.delete(n) },
    clients: { claim: async () => {} }, location: { origin: "https://app.test" },
    fetch: async (r) => {
      calls.push(r.url ?? r);
      const a = answers.length > 1 ? answers.shift() : answers[0];
      if (a === "down") throw new TypeError("Failed to fetch");
      return reply(a);
    },
    setTimeout: (f) => setTimeout(f, 0), clearTimeout, AbortController, Response, URL, console,
  });
  const get = async (path, mode = "no-cors") => {
    let out;
    handlers.fetch({ request: { url: "https://app.test" + path, method: "GET", mode }, respondWith: (p) => (out = p), waitUntil() {} });
    return out;
  };
  return { get, calls, stores };
}

test("a page opened during a restart gets a reconnecting page that retries itself", async () => {
  for (const answer of [502, 503, 504, "down"]) {
    const res = await worker([answer]).get("/ideas/5", "navigate");
    const html = await res.text();
    assert.match(html, /Reconnecting/);
    assert.match(html, /location\.reload/);
    assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
  }
});

test("a normal page, and a real 404, pass through", async () => {
  assert.equal(await (await worker([200]).get("/ideas/5", "navigate")).text(), "ok");
  assert.equal((await worker([404]).get("/nope", "navigate")).status, 404);
});

test("the home screen opens from the saved copy while the server restarts", async () => {
  const w = worker([200, 502]);
  await w.get("/", "navigate");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(await (await w.get("/", "navigate")).text(), "ok");
  const cold = await worker([502]).get("/", "navigate");
  assert.match(await cold.text(), /Reconnecting/);
});

test("app files are retried through a restart, and only successes are saved", async () => {
  const w = worker([502, "down", 200]);
  assert.equal((await w.get("/_next/static/chunks/a.js")).status, 200);
  assert.equal(w.calls.length, 3);
  const dead = worker([502]);
  assert.equal((await dead.get("/_next/static/chunks/b.js")).status, 502);
  assert.equal([...(dead.stores.get("tt-static-v2") ?? [])].length, 0);
});
