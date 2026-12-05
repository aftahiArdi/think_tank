import test from "node:test";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const css = ["app/themes.css", "app/themes-diinki.css", "app/themes-artists.css", "app/themes-brutalist.css"].map((f) => readFileSync(join(root, f), "utf8")).join("\n");
const NEW = ["retro", "snow-leopard", "ios-6", "catppuccin", "gruvbox", "dracula", "tactical", "braun", "runner", "phantom", "void", "lookout", "antiquity", "retroism-dark", "aero", "aero-pool", "balatro", "retrofuture", "blackboard", "marigold", "willow", "durer", "aivazovsky"];
// Light themes added since: held to the same readability, not darkness.
const LIGHT = ["nier-beige", "retroism", "lilies", "haeckel", "brutalist"];

function vars(name: string): Record<string, string> {
  // A theme may have other one-line rules too: its colour block sets --background.
  const block = [...css.matchAll(new RegExp(`\\n:root\\[data-theme="${name}"\\] \\{([^}]*)\\}`, "g"))]
    .find((m) => m[1].includes("--background:"));
  assert.ok(block, `${name} has no colour block`);
  return Object.fromEntries([...block[1].matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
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

for (const name of NEW) {
  test(`${name} is dark`, () => {
    const v = vars(name);
    for (const k of ["background", "card", "popover"]) assert.ok(lum(v[k]) < 0.06, `${k} ${v[k]} is too light`);
  });
}
for (const name of [...NEW, ...LIGHT]) {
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
