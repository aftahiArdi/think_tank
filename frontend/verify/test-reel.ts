import test from "node:test";
import assert from "node:assert";
import { releaseVelocity, targetSlide } from "../lib/utils/reel";

// dy > 0: finger moved down (towards the note before). velocity is px per ms.
const go = (dy: number, v = 0, from = 3, count = 10) => targetSlide(from, dy, v, count);

test("held and dragged up goes to the next note, even slowly and not far", () => assert.strictEqual(go(-60), 4));
test("held and dragged down goes to the note before", () => assert.strictEqual(go(60), 2));
test("a tiny nudge springs back", () => { assert.strictEqual(go(-20), 3); assert.strictEqual(go(20), 3); });
test("a quick flick counts even when short", () => { assert.strictEqual(go(-20, -0.8), 4); assert.strictEqual(go(20, 0.8), 2); });
test("dragging one way then flicking back cancels", () => assert.strictEqual(go(-200, 0.8), 3));
test("a long drag still moves only one note", () => assert.strictEqual(go(-700, -3), 4));
test("never goes past either end", () => { assert.strictEqual(go(200, 1, 0), 0); assert.strictEqual(go(-200, -1, 9), 9); });
test("velocity is what the finger was doing at release", () => {
  const moving = [{ t: 0, y: 500 }, { t: 20, y: 470 }, { t: 40, y: 440 }];
  assert.ok(releaseVelocity(moving, 45) < -1);
  assert.strictEqual(releaseVelocity(moving, 600), 0); // held still before letting go
  assert.strictEqual(releaseVelocity([], 5), 0);
  // a busy phone reports fewer, wider-spaced movements; direction still counts
  assert.ok(releaseVelocity([{ t: 0, y: 400 }, { t: 110, y: 500 }], 115) > 0.35);
});
