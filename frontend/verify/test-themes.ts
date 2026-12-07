import test from "node:test";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { THEMES } from "../lib/themes";

const root = process.cwd();
// Every theme stylesheet globals.css imports, plus globals.css itself.
const globals = readFileSync(join(root, "app/globals.css"), "utf8");
const css = [globals, ...[...globals.matchAll(/@import "\.\/(themes[\w-]*\.css)";/g)].map((m) => readFileSync(join(root, "app", m[1]), "utf8"))].join("\n");
// Light or dark comes from each theme's entry in lib/themes.ts.
const DARK = THEMES.filter((t) => !t.light).map((t) => t.name as string);
const LIGHT = THEMES.filter((t) => t.light).map((t) => t.name as string);

/** rgba(...) laid over the theme's background, as the eye sees it. */
function solid(c: string, under: string): string {
  const m = c.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+))?\s*\)$/);
  if (!m) return c;
  const a = m[4] === undefined ? 1 : Number(m[4]);
  return "#" + [1, 2, 3].map((i) => Math.round(Number(m[i]) * a + parseInt(under.slice(2 * i - 1, 2 * i + 1), 16) * (1 - a)).toString(16).padStart(2, "0")).join("");
}
function vars(name: string): Record<string, string> {
  // Every block for exactly this theme (with or without :root), merged in order,
  // so a later override wins as it does in the browser.
  const blocks = [...css.matchAll(new RegExp(`\\n(?::root)?\\[data-theme="${name}"\\] \\{([^}]*)\\}`, "g"))].map((m) => m[1]);
  assert.ok(blocks.some((b) => b.includes("--background:")), `${name} has no colour block`);
  const v: Record<string, string> = Object.fromEntries(blocks.flatMap((b) => [...b.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()])));
  for (const k of Object.keys(v)) v[k] = solid(v[k], v.background);
  return v;
}
function lum(hex: string): number {
  assert.match(hex, /^#[0-9a-f]{6}$/);
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

for (const name of DARK) {
  test(`${name} is dark`, () => {
    const v = vars(name);
    for (const k of ["background", "card", "popover"]) assert.ok(lum(v[k]) < 0.06, `${k} ${v[k]} is too light`);
  });
}
for (const name of [...DARK, ...LIGHT]) {
  test(`${name} is readable`, () => {
    const v = vars(name);
    for (const [a, b] of [["foreground", "background"], ["card-foreground", "card"], ["muted-foreground", "card"],
      ["muted-foreground", "background"], ["muted-foreground", "muted"], ["primary-foreground", "primary"]]) {
      assert.ok(contrast(v[a], v[b]) >= 4.5, `${a} on ${b}: ${contrast(v[a], v[b]).toFixed(2)}`);
    }
  });
  test(`${name} can be chosen`, () => {
    for (const file of ["lib/types.ts", "lib/themes.ts"]) {
      assert.ok(readFileSync(join(root, file), "utf8").includes(`"${name}"`), `missing from ${file}`);
    }
  });
}

// Every theme sets its own type face, except the house look and two that keep the system font on purpose.
const PLAIN_FONT = ["minimal-dark", "lilies", "retroism"];
const ALL = [...readFileSync(join(root, "lib/themes.ts"), "utf8").matchAll(/^\s*\{ name: "([\w-]+)"/gm)].map((m) => m[1]);
for (const name of ALL.filter((n) => !PLAIN_FONT.includes(n))) {
  test(`${name} has its own font`, () => {
    const esc = name.replace(/-/g, "\\-");
    assert.match(css, new RegExp(`data-theme="${esc}"\\][^{]*\\{[^}]*font-family`), "no font-family rule");
  });
}
test("every font file a theme names exists", () => {
  for (const m of css.matchAll(/url\((\/themes\/fonts\/[^)]+)\)/g)) {
    assert.ok(require("node:fs").existsSync(join(root, "public", m[1])), m[1]);
  }
});
