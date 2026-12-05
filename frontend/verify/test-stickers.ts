import test from "node:test";
import assert from "node:assert/strict";
import { clampPlaced, handleDrag, newPlaced, pinch, toSave, MIN_SIZE, type Placed } from "../lib/stickers";

const p: Placed = { key: "a", sticker_id: 1, url: "/s", width: 512, height: 256, x: 0.5, y: 0.4, size: 0.2, rotation: 0 };

test("a new sticker is modest and slightly askew", () => {
  const s = newPlaced({ id: 7, url: "/u", width: 10, height: 10 }, 0.5, 1, () => 1);
  assert.deepEqual([s.sticker_id, s.x, s.y, s.size], [7, 0.5, 1, 0.28]);
  assert.ok(Math.abs(s.rotation) <= 12 || Math.abs(s.rotation - 360) <= 12);
});

test("values stay on the note", () => {
  const s = clampPlaced({ ...p, x: 2, y: 99, size: 0, rotation: -90 }, 3);
  assert.deepEqual([s.x, s.y, s.size, s.rotation], [1, 3, MIN_SIZE, 270]);
});

test("dragging the corner handle resizes and turns around the middle", () => {
  const s = handleDrag(p, { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 20 });
  assert.ok(Math.abs(s.size - 0.4) < 1e-9);
  assert.ok(Math.abs(s.rotation - 90) < 1e-9);
  assert.equal(handleDrag(p, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 5, y: 5 }).size, p.size);
});

test("two fingers move, resize and turn it", () => {
  const s = pinch(p, [{ x: 0, y: 0 }, { x: 100, y: 0 }], [{ x: 100, y: 0 }, { x: 100, y: 200 }], 400);
  assert.ok(Math.abs(s.size - 0.4) < 1e-9);
  assert.ok(Math.abs(s.rotation - 90) < 1e-9);
  assert.ok(Math.abs(s.x - 0.625) < 1e-9 && Math.abs(s.y - 0.65) < 1e-9);
});

test("only positions are saved", () => {
  assert.deepEqual(toSave([p]), [{ sticker_id: 1, x: 0.5, y: 0.4, size: 0.2, rotation: 0 }]);
});
