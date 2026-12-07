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

import { contrast } from "../lib/caret-styles";
test("caret colour stands out from the page and cards (≥ 3:1)", () => {
  for (const t of THEMES) {
    const c = caretFor(t.name)!;
    assert.ok(contrast(c.accent, t.bg) >= 3, `${t.name} on bg: ${contrast(c.accent, t.bg).toFixed(2)}`);
    if (t.card.startsWith("#")) assert.ok(contrast(c.accent, t.card) >= 3, `${t.name} on card: ${contrast(c.accent, t.card).toFixed(2)}`);
  }
});
test("themes that already contrast keep their exact accent", () => {
  assert.strictEqual(caretFor("forest")!.accent, "#4ade80");
  assert.strictEqual(caretFor("lilies")!.accent, "#44603c");
});
