import test from "node:test";
import assert from "node:assert";
import { THEMES } from "../lib/themes";
import { CARET_STYLES, THEME_CARET, caretFor } from "../lib/caret-styles";

test("every theme has a caret style", () => {
  for (const t of THEMES) assert.ok(THEME_CARET[t.name] in CARET_STYLES, t.name);
});
test("caret takes the theme's accent and background", () => {
  const c = caretFor("forest")!;
  assert.strictEqual(c.accent, "#4ade80");
  assert.strictEqual(c.bg, "#0d1210");
  assert.strictEqual(c.id, "soft");
});
test("unknown theme has no themed caret", () => {
  assert.strictEqual(caretFor("nope"), null);
  assert.strictEqual(caretFor(null), null);
});
test("springs are sane", () => {
  for (const [id, s] of Object.entries(CARET_STYLES)) {
    assert.ok(s.head > s.tail && s.tail > 0, id);
    assert.ok(s.maxTrail > 0 && (s.caret === "block" || s.width > 0), id);
  }
});
