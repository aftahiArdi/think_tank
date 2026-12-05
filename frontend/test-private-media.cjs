const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { runInNewContext } = require("node:vm");

test("private media bypasses HTTP cache and activation deletes the older thumbnail cache", async () => {
  const listeners = {};
  const removed = [];
  const requests = [];
  const origin = "https://think-tank.test";
  const cached = ["tt-static-v2", "tt-shell-v1", "tt-thumbs-v1", "tt-thumbs-v2"];
  runInNewContext(readFileSync(join(__dirname, "public/sw.js"), "utf8"), {
    URL,
    location: { origin },
    self: { addEventListener: (event, action) => { listeners[event] = action; } },
    clients: { claim: async () => {} },
    caches: {
      keys: async () => cached,
      delete: async name => { removed.push(name); },
    },
    fetch: async (request, options) => {
      requests.push({ request, cache: options.cache });
      return { status: 404, ok: false };
    },
  });

  let activation;
  listeners.activate({ waitUntil: promise => { activation = promise; } });
  await activation;
  assert.deepEqual(removed, ["tt-thumbs-v1", "tt-thumbs-v2"]);

  let response;
  const request = { url: `${origin}/api/flask/uploads/thumb/240/example.png`, method: "GET" };
  listeners.fetch({ request, respondWith: promise => { response = promise; } });
  assert.equal((await response).status, 404);
  assert.deepEqual(requests.at(-1), { request, cache: "no-store" });
});
