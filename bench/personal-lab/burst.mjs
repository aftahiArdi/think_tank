import assert from "node:assert/strict";
import {delay, stats, token} from "./common.mjs";

const origin = process.argv[2];
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const mode = process.argv[3] || "personal";
const concurrency = Number(process.argv[4] || 10);
const clients = Array.from({length: concurrency}, (_, i) => (i % 10) + 1);
const samples = [];
const paths = (id, n) => [
  "/ideas?limit=25",
  "/ideas/search?q=moonlight",
  "/ideas/" + (id * 1000 + 7),
  "/ideas?limit=25",
][n % 4];
async function request(id, path, group, options = {}) {
  const start = performance.now();
  try {
    const result = await fetch(origin + "/api/flask" + path, {
      ...options,
      headers: {cookie: "think_tank_auth=" + token(id), ...options.headers},
      signal: AbortSignal.timeout(12_000),
    });
    const body = await result.text();
    samples.push({group, ms: performance.now() - start, status: result.status,
      upstream: result.headers.get("x-lab-upstream")});
    return result.ok ? JSON.parse(body) : null;
  } catch (error) {
    samples.push({group, ms: performance.now() - start, status: 0, error: error.message});
    return null;
  }
}
async function upload(id, idea, serial) {
  const boundary = "LocalLabUpload" + id + "-" + serial;
  const head = Buffer.from("--" + boundary + "\r\nContent-Disposition: form-data; name=\"idea_id\"\r\n\r\n" + idea +
    "\r\n--" + boundary + "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"sample-" + serial +
    ".txt\"\r\nContent-Type: text/plain\r\n\r\n");
  const tail = Buffer.from("\r\n--" + boundary + "--\r\n");
  const chunk = Buffer.alloc(128 * 1024, 65);
  async function* stream() {
    yield head;
    for (let i = 0; i < 16; i++) {
      await delay(85);
      yield chunk;
    }
    yield tail;
  }
  return request(id, "/upload", "upload", {
    method: "POST", duplex: "half", body: stream(),
    headers: {
      "content-type": "multipart/form-data; boundary=" + boundary,
      "content-length": String(head.length + 16 * chunk.length + tail.length),
    },
  });
}
async function reads(rounds) {
  for (let n = 0; n < rounds; n++) {
    await Promise.all(clients.map(id => request(id, paths(id, n), "personal reads")));
    if (mode !== "personal") await delay(85);
  }
}
async function main() {
  if (mode === "failover") {
    for (let i = 0; i < 18; i++) {
      await Promise.all([1,2,3,4].map(id => request(id, paths(id, i), "failover reads")));
      await delay(175);
    }
  } else {
    await Promise.all(clients.map(id => request(id, paths(id, 0), "warmup")));
    samples.length = 0;
    if (mode === "personal") {
      await reads(12);
    } else {
      const seed = Date.now();
      const activeUploads = clients.slice(0, 8);
      const cap = mode === "bounded" ? 3 : 8;
      let next = 0;
      const jobs = Array.from({length: cap}, async () => {
        while (next < activeUploads.length) {
          const index = next++;
          const user = activeUploads[index];
          await upload(user, user * 1000, seed + index);
        }
      });
      const writes = (async () => {
        await delay(290);
        await Promise.all(clients.map((id, i) => request(id, "/ideas", "text writes", {
          method: "POST", headers: {"content-type": "application/json"},
          body: JSON.stringify({content: "Purely synthetic lab capture.", client_id: "lab-" + seed + "-" + i}),
        })));
      })();
      await Promise.all([...jobs, writes, (async () => { await delay(130); await reads(10); })()]);
    }
  }
  const groups = [...new Set(samples.map(row => row.group))];
  for (const group of groups) {
    const rows = samples.filter(row => row.group === group);
    console.log(JSON.stringify({
      mode, concurrency, group, ...stats(rows.map(row => row.ms)),
      failures: rows.filter(row => row.status < 200 || row.status >= 300).length,
      upstreams: [...new Set(rows.flatMap(row => row.upstream ? [row.upstream] : []))],
    }));
  }
}
await main();
