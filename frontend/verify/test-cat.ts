import test from "node:test";
import assert from "node:assert/strict";
import { newCat, petCat, TOO_MUCH, PATIENCE_MS, AWAY_MS, type Cat, type CatAct } from "../lib/cat";

function press(times: number[]) {
  let cat: Cat = newCat();
  const acts: (CatAct | null)[] = [];
  for (const t of times) { const r = petCat(cat, t); cat = r.cat; acts.push(r.act); }
  return { cat, acts };
}

test("gentle petting cycles through different tricks and never flees", () => {
  const { acts } = press(Array.from({ length: 20 }, (_, i) => i * 3000));
  assert.ok(!acts.includes("flee"));
  assert.ok(new Set(acts).size >= 5);
  acts.slice(1).forEach((a, i) => assert.notEqual(a, acts[i]));
});

test("too much petting makes it run away", () => {
  const { acts } = press(Array.from({ length: TOO_MUCH }, (_, i) => i * 300));
  assert.equal(acts.at(-1), "flee");
  assert.equal(acts.filter((a) => a === "flee").length, 1);
});

test("while away it ignores you, then comes back calm", () => {
  const fast = Array.from({ length: TOO_MUCH }, (_, i) => i * 300);
  const fled = fast.at(-1)!;
  const { acts } = press([...fast, fled + 100, fled + AWAY_MS - 1, fled + AWAY_MS + 1, fled + AWAY_MS + 200]);
  assert.deepEqual(acts.slice(TOO_MUCH, TOO_MUCH + 2), [null, null]);
  assert.ok(acts.slice(TOO_MUCH + 2).every((a) => a && a !== "flee"));
});

test("old presses are forgotten", () => {
  const { acts } = press(Array.from({ length: TOO_MUCH * 2 }, (_, i) => i * (PATIENCE_MS / (TOO_MUCH - 2))));
  assert.ok(!acts.includes("flee"));
});
