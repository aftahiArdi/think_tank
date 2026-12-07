import test from "node:test";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { THEMES } from "../lib/themes";
import { coverage, SURFACES } from "./theme-coverage";

// Surfaces older themes leave to the default look (snapshot 2026-12-07). A theme
// may only lose entries here, never gain them; a new theme gets none.
const GAPS: Record<string, string[]> = JSON.parse(readFileSync(join(process.cwd(), "verify/theme-coverage-gaps.json"), "utf8"));

for (const t of THEMES) {
  test(`${t.name} styles every part of the app`, () => {
    const allowed = new Set(GAPS[t.name] ?? []);
    const missing = Object.entries(coverage(t.name)).filter(([id, ok]) => !ok && !allowed.has(id))
      .map(([id]) => `${id} (${SURFACES.find((s) => s.id === id)!.what})`);
    assert.deepStrictEqual(missing, [], "see docs/adding-a-theme.md");
  });
}
test("the gaps list names only real themes and surfaces", () => {
  for (const [name, ids] of Object.entries(GAPS)) {
    assert.ok(THEMES.some((t) => t.name === name), name);
    for (const id of ids) assert.ok(SURFACES.some((s) => s.id === id), id);
  }
});
