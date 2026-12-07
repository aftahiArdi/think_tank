// Which parts of the app each theme styles. `npm run theme:coverage` prints the
// table; verify/test-theme-coverage.ts fails if a theme added after 2026-12-07
// skips any. The checklist behind these hooks: docs/adding-a-theme.md.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postcss from "postcss";
import { THEMES } from "../lib/themes";

export const SURFACES: { id: string; what: string; hook: string }[] = [
  { id: "colours", what: "colour variables (--background … --ring)", hook: "--background" },
  { id: "font", what: "its own type face", hook: "font-family" },
  { id: "card", what: "idea cards", hook: ".tt-card" },
  { id: "panel", what: "panels (Flashback, Rewind, threads)", hook: ".tt-panel" },
  { id: "well", what: "insets (tab track, inputs)", hook: ".tt-well" },
  { id: "capture", what: "the capture box", hook: ".tt-capture-input" },
  { id: "header", what: "the top bar", hook: ".tt-header" },
  { id: "title", what: "the app name in the top bar", hook: ".tt-title" },
  { id: "bottombar", what: "the bottom bar", hook: ".tt-glass" },
  { id: "tabs", what: "the selected tab", hook: ".tt-thumb" },
  { id: "keys", what: "small round buttons", hook: ".tt-key" },
  { id: "fab", what: "the new-idea button", hook: "nav button" },
  { id: "sheet", what: "the new-idea sheet", hook: '[role=dialog][aria-label="New idea"]' },
  { id: "rewind", what: "Rewind", hook: '[aria-label="Rewind"]' },
  { id: "banner", what: "banners", hook: ".tt-banner" },
];

const root = process.cwd();
const globals = readFileSync(join(root, "app/globals.css"), "utf8");
const files = [globals, ...[...globals.matchAll(/@import "\.\/(themes[\w-]*\.css)";/g)].map((m) => readFileSync(join(root, "app", m[1]), "utf8"))];

// theme -> surfaces it styles. A rule counts for a theme when one of its
// selectors names that theme (data-theme="x") and the hook: a class or
// selector piece for most, a declaration for colours and font.
const seen = new Map<string, Set<string>>();
for (const text of files) {
  postcss.parse(text).walkRules((rule) => {
    const decls = rule.nodes.filter((n): n is postcss.Declaration => n.type === "decl").map((d) => d.prop);
    for (const sel of rule.selectors) {
      for (const m of sel.matchAll(/data-theme="([\w-]+)"/g)) {
        const got = seen.get(m[1]) ?? new Set<string>();
        for (const s of SURFACES) {
          if (s.hook.startsWith("--") || s.hook === "font-family" ? decls.includes(s.hook) : sel.includes(s.hook)) got.add(s.id);
        }
        seen.set(m[1], got);
      }
    }
  });
}

export function coverage(name: string): Record<string, boolean> {
  const got = seen.get(name) ?? new Set<string>();
  return Object.fromEntries(SURFACES.map((s) => [s.id, got.has(s.id)]));
}

if (require.main === module) {
  const ids = SURFACES.map((s) => s.id);
  console.log("theme".padEnd(18) + ids.map((i) => i.slice(0, 6).padEnd(7)).join(""));
  for (const t of THEMES) {
    const c = coverage(t.name);
    console.log(t.name.padEnd(18) + ids.map((i) => (c[i] ? "  ✓    " : "  ·    ")).join(""));
  }
  console.log("\n" + SURFACES.map((s) => `${s.id}: ${s.what}`).join("\n"));
}
