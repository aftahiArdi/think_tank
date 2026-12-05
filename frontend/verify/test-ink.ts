import test from "node:test";
import assert from "node:assert";
import { canSave, exportScale, fitView, isDraft, pinchView, straighten, toPage, visibleStrokes, MAX_ZOOM, type Op, type Stroke } from "../lib/utils/ink";

const s = (tool: Stroke["tool"]): Stroke => ({ tool, color: "#fff", size: 4, pen: true, points: [[0, 0, 0.5]] });
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);

test("clear hides what came before, and undoing it brings it back", () => {
  const ops: Op[] = [s("pen"), { tool: "clear" }, s("marker")];
  assert.deepEqual(visibleStrokes(ops).map((o) => o.tool), ["marker"]);
  assert.deepEqual(visibleStrokes(ops.slice(0, 1)).map((o) => o.tool), ["pen"]);
});
test("nothing but eraser marks, or a cleared page, cannot be saved", () => {
  assert.equal(canSave([]), false);
  assert.equal(canSave([s("eraser")]), false);
  assert.equal(canSave([s("pen"), { tool: "clear" }]), false);
  assert.equal(canSave([s("pen")]), true);
});
test("a page is fitted and centred, as after turning the iPad", () => {
  const v = fitView({ w: 800, h: 1000 }, { w: 1000, h: 500 });
  close(v.scale, 0.5); close(v.x, 300); close(v.y, 0);
});
test("pinching keeps the spot between the fingers under them", () => {
  const start = { scale: 1, x: 0, y: 0 };
  const v = pinchView(start, [{ x: 100, y: 100 }, { x: 200, y: 100 }], [{ x: 100, y: 200 }, { x: 300, y: 200 }], 0.5);
  close(v.scale, 2);
  const p = toPage(v, 200, 200); close(p.x, 150); close(p.y, 100);
});
test("zoom stays within limits", () => {
  const v = pinchView({ scale: 1, x: 0, y: 0 }, [{ x: 0, y: 0 }, { x: 10, y: 0 }], [{ x: 0, y: 0 }, { x: 900, y: 0 }], 0.5);
  close(v.scale, MAX_ZOOM);
});
test("holding at the end of a wobbly line makes it straight", () => {
  const pts = Array.from({ length: 30 }, (_, i) => [i * 10, Math.sin(i) * 4, 0.6]);
  const out = straighten(pts);
  assert.equal(out.length, 2); assert.deepEqual([out[0][0], out[1][0]], [0, 290]);
});
test("curves, loops and dots are left alone", () => {
  const arc = Array.from({ length: 30 }, (_, i) => [Math.cos(i / 10) * 100, Math.sin(i / 10) * 100, 0.5]);
  assert.equal(straighten(arc), arc);
  const loop = [...arc, ...arc.slice().reverse()]; assert.equal(straighten(loop), loop);
  const dot = [[0, 0, 0.5], [2, 1, 0.5]]; assert.equal(straighten(dot), dot);
});
test("exports stay within what iPad can handle", () => {
  close(exportScale({ w: 800, h: 1000 }), 2);
  close(exportScale({ w: 4096, h: 1000 }), 1);
});
test("a damaged saved drawing is ignored", () => {
  assert.equal(isDraft(null), false);
  assert.equal(isDraft({ page: { w: 0, h: 10 }, ops: [] }), false);
  assert.equal(isDraft({ page: { w: 10, h: 10 }, ops: [{ tool: "pen" }] }), false);
  assert.equal(isDraft({ page: { w: 10, h: 10 }, ops: [s("pen"), { tool: "clear" }] }), true);
});
