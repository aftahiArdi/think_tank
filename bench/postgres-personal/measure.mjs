import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

const [engine, size, round] = process.argv.slice(2);
const api = process.env.TT_COMPARE_API;
const web = process.env.TT_COMPARE_WEB;
const key = process.env.TT_LAB_KEY;
const secret = process.env.TT_LAB_COOKIE;
const prefix = `labsearch-${round}`;

const users = Array.from({ length: 10 }, (_, i) => {
  const user = `demo${i + 1}`;
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const value = `v2.${user}.${expires}`;
  const signature = createHmac("sha256", secret).update(value).digest("hex");
  return {
    user,
    id: i + 1,
    browser: { cookie: `think_tank_auth=${value}.${signature}` },
    backend: { "x-internal-key": key, "x-think-tank-user": user },
  };
});

async function send(user, path, body, direct = false) {
  const start = performance.now();
  const base = direct ? api : `${web}/api/flask`;
  const options = { headers: { ...user[direct ? "backend" : "browser"] }, signal: AbortSignal.timeout(30000) };
  if (body) {
    options.method = "POST";
    options.body = JSON.stringify(body);
    options.headers["content-type"] = "application/json";
  }
  const response = await fetch(base + path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(`${path}: ${response.status} ${JSON.stringify(data)}`);
  const timing = {};
  for (const field of (response.headers.get("server-timing") || "").split(", ")) {
    const match = /^(\w+);dur=([\d.]+)$/.exec(field);
    if (match) timing[match[1]] = +match[2];
  }
  return { data, elapsed: performance.now() - start, timing, status: response.status };
}

const paths = {
  common: () => "/ideas/search?q=private%20reflec&limit=50",
  prefix: () => "/ideas/search?q=mo&limit=50",
  rare: () => "/ideas/search?q=ultramarin&limit=50",
  tag: u => `/ideas/search?q=moon&tag_id=${u.id}&limit=50`,
  links: () => "/ideas/search?q=moon&links=1&limit=50",
  recent: () => "/ideas?limit=50",
};
const fixtures = {};
for (const [label, path] of Object.entries(paths)) {
  const { data } = await send(users[0], path(users[0]));
  assert(data.ideas.length && data.ideas.every(idea => idea.owner_username === "demo1"));
  fixtures[label] = { total: data.total, count: data.ideas.length };
  if (label === "rare") fixtures[label].ids = data.ideas.map(idea => idea.id).sort((a, b) => a - b);
  if (label === "tag") assert(data.ideas.every(idea => idea.tags.some(tag => tag.id === 1)));
  if (label === "links") assert(data.ideas.every(idea => idea.content.includes("https://")));
}
assert.equal((await send(users[0], "/ideas/search?q=crossaccountsentinel")).data.total, 0);
assert.equal((await send(users[9], "/ideas/search?q=crossaccountsentinel")).data.total, 1);
const save = { content: `synthetic mutation regression ${prefix}`, client_id: `${prefix}-correctness`, tag_ids: [1] };
const first = await send(users[0], "/ideas", save);
const second = await send(users[0], "/ideas", save);
assert.equal(first.status, 201);
assert.equal(second.status, 200);
assert.equal(first.data.id, second.data.id);
const created = (await send(users[0], "/ideas/search?q=mutation%20regression&tag_id=1")).data;
assert(created.ideas.some(idea => idea.id === first.data.id));
console.log(JSON.stringify({engine, size: +size, round: +round, fixtures}));

function p95(numbers) {
  if (numbers.length === 0) return undefined;
  const sorted = numbers.toSorted((a,b) => a-b);
  return +sorted[Math.ceil(sorted.length * 0.95) - 1].toFixed(2);
}

const sequence = ["recent", "common", "prefix", "recent", "save", "rare", "links", "recent", "tag", "save"];
for (const concurrency of [1, 10]) {
  for (const direct of [false, true]) {
    // Prime query plans and frontend before the timed batch.
    await Promise.all(users.slice(0, concurrency).map(u => send(u, paths.common(u), undefined, direct)));
    const begun = performance.now();
    const observations = (await Promise.all(users.slice(0, concurrency).map(async (u, index) => {
      const out = [];
      for (let step = 0; step < 50; step++) {
        const kind = sequence[(step + index * 3) % sequence.length];
        const body = kind === "save" ? {
          content: "Synthetic note from the mixed workload",
          client_id: `${prefix}-${concurrency}-${direct}-${u.id}-${step}`,
          tag_ids: [u.id],
        } : undefined;
        const result = await send(u, body ? "/ideas" : paths[kind](u), body, direct);
        assert(!body || result.status === 201);
        out.push({ ...result, kind });
      }
      return out;
    }))).flat();
    const labels = [...new Set(observations.map(record => record.kind))];
    const types = Object.fromEntries(labels.map(label => {
      const rows = observations.filter(record => record.kind === label);
      const phases = [...new Set(rows.flatMap(row => Object.keys(row.timing)))];
      return [label, {
        samples: rows.length,
        p95ms: p95(rows.map(row => row.elapsed)),
        phases: Object.fromEntries(phases.map(phase => [phase, p95(rows.flatMap(row => row.timing[phase] === undefined ? [] : [row.timing[phase]]))])),
      }];
    }));
    console.log(JSON.stringify({
      engine, size: +size, round: +round, concurrency, access: direct ? "flask" : "next",
      opsPerSecond: +(observations.length * 1000 / (performance.now() - begun)).toFixed(1),
      types,
    }));
  }
}
