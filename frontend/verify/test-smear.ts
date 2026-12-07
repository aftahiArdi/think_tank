import test from "node:test";
import assert from "node:assert";
import { hull, rest, step, MAX_TRAIL, type Corner, type Pt } from "../lib/utils/smear";

const caret = (x: number, y: number): Pt[] => [[x, y], [x + 2, y], [x + 2, y + 20], [x, y + 20]];
const run = (c: Corner[], to: Pt[], ms: number, frame: number) => {
  let landed = false;
  for (let t = 0; t < ms - 1e-6; t += frame) landed = step(c, to, frame);
  return landed;
};

test("lands quickly and exactly", () => {
  const c = rest(caret(0, 0));
  assert.ok(run(c, caret(100, 0), 300, 1000 / 60));
  assert.ok(Math.abs(c[0].x - 100) < 0.5);
});
test("never overshoots from rest", () => {
  const c = rest(caret(0, 0));
  for (let i = 0; i < 40; i++) {
    step(c, caret(90, 0), 8);
    assert.ok(c[0].x <= 90 + 1e-6 && c[1].x <= 92 + 1e-6);
  }
});
test("same motion at 60 and 120 Hz", () => {
  const a = rest(caret(0, 0)), b = rest(caret(0, 0));
  run(a, caret(60, 0), 100, 1000 / 60);
  run(b, caret(60, 0), 100, 1000 / 120);
  a.forEach((p, i) => assert.ok(Math.abs(p.x - b[i].x) < 1.5, `${p.x} ${b[i].x}`));
});
test("leading edge runs ahead of the tail", () => {
  const c = rest(caret(0, 0));
  step(c, caret(80, 0), 33);
  assert.ok(c[1].x - 2 > c[0].x);
});
test("keeps its speed when the target moves mid flight", () => {
  const c = rest(caret(0, 0));
  step(c, caret(40, 0), 32);
  const speed = c[1].vx;
  step(c, caret(50, 0), 0.01);
  assert.ok(speed > 0 && Math.abs(c[1].vx - speed) < speed * 0.05);
});
const length = (c: Corner[]) => Math.max(...c.map((p) => p.x)) - Math.min(...c.map((p) => p.x));
test("a long jump stretches, but never into a long beam", () => {
  const c = rest(caret(0, 0));
  step(c, caret(250, 0), 16.7);
  assert.ok(length(c) > 25, `${length(c)}`);
  const d = rest(caret(0, 0));
  for (let i = 0; i < 20; i++) {
    step(d, caret(1500, 0), 16.7);
    assert.ok(length(d) <= MAX_TRAIL + 2 + 1e-6, `${length(d)}`);
  }
});
test("outline of crossed corners keeps the extremes", () => {
  const out = hull([[0, 0], [10, 10], [10, 0], [0, 10], [5, 5]]);
  assert.strictEqual(out.length, 4);
});
test("tuned springs keep their own trail cap and still land", () => {
  const tune = { head: 90, tail: 40, maxTrail: 60 };
  const c = rest(caret(0, 0));
  for (let i = 0; i < 10; i++) {
    step(c, caret(1500, 0), 16.7, tune);
    assert.ok(length(c) <= 62 + 1e-6, `${length(c)}`);
  }
  const d = rest(caret(0, 0));
  let landed = false;
  for (let t = 0; t < 300 && !landed; t += 1000 / 60) landed = step(d, caret(100, 0), 1000 / 60, tune);
  assert.ok(landed);
});
