import test from "node:test";
import assert from "node:assert";
import { THEMES } from "../lib/themes";
import { THEME_POINTER, hotspot, mix, pointerSvg, SIZE } from "../lib/pointer-images";

const KINDS = ["arrow", "hand", "text"] as const;

test("every theme has a pointer look", () => {
  for (const t of THEMES) assert.ok(THEME_POINTER[t.name], t.name);
});
test("pointers stay 32 px and use the theme accent", () => {
  assert.ok(SIZE <= 32);
  for (const t of THEMES) for (const k of KINDS) {
    const svg = pointerSvg(k, THEME_POINTER[t.name], t.accent, t.bg);
    assert.match(svg, /^<svg [^>]*width="32" height="32" viewBox="0 0 32 32">/, `${t.name} ${k}`);
    assert.ok(svg.endsWith("</svg>"));
    assert.ok(svg.toLowerCase().includes(t.accent.toLowerCase()), `${t.name} ${k} uses its accent`);
  }
});
test("hotspots sit inside the image", () => {
  for (const t of THEMES) for (const k of KINDS) {
    const [x, y] = hotspot(k, THEME_POINTER[t.name]);
    assert.ok(x >= 0 && y >= 0 && x < SIZE && y < SIZE);
  }
});
test("mix blends hex colours", () => {
  assert.strictEqual(mix("#000000", "#ffffff", 0.5), "#808080");
  assert.strictEqual(mix("#4ade80", "#4ade80", 0.3), "#4ade80");
});

import { outlineFor } from "../lib/pointer-images";
import { caretFor, contrast } from "../lib/caret-styles";
test("pointer outline contrasts with its fill (≥ 4.5:1) and is thick enough to show", () => {
  for (const t of THEMES) {
    const fill = caretFor(t.name)!.accent;
    assert.ok(contrast(fill, outlineFor(fill)) >= 4.5, t.name);
    assert.match(pointerSvg("arrow", "standard", fill, outlineFor(fill)), /stroke-width="(2\.[5-9]|3)"/);
  }
});
