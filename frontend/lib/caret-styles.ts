// Themed text cursor, smear and mouse pointers: a handful of styles shared by
// themes that feel alike, each in the theme's own accent colour. The Settings
// switch "Themed cursor" (off = the plain cursor and smear from before) is kept
// per device. See docs/superpowers/specs/2026-12-07-theme-cursors-design.md.
import type { ThemeName } from "./types";
import { THEMES } from "./themes";

export type CaretStyleId = "soft" | "glow" | "terminal" | "pixel" | "ink" | "chalk" | "hard";

export interface CaretStyle {
  /** Resting cursor: a bar `width` px wide, or a character-wide block. */
  caret: "bar" | "block";
  width: number;
  blink: "smooth" | "hard" | "none";
  /** Halo around the cursor and trail, in px (0 = none). */
  glow: number;
  /** How the moving trail is drawn. */
  trail: "fade" | "pixel" | "taper" | "chalk" | "scan" | "cut";
  /** Spring speeds and longest trail, as in lib/utils/smear.ts. */
  head: number;
  tail: number;
  maxTrail: number;
  /** The light touch on the mouse pointers. */
  pointer: "standard" | "pixel" | "slim" | "halo";
}

export const CARET_STYLES: Record<CaretStyleId, CaretStyle> = {
  soft:     { caret: "bar",   width: 2,   blink: "smooth", glow: 0, trail: "fade",  head: 60, tail: 28, maxTrail: 140, pointer: "standard" },
  glow:     { caret: "bar",   width: 2.5, blink: "smooth", glow: 9, trail: "fade",  head: 50, tail: 20, maxTrail: 180, pointer: "halo" },
  terminal: { caret: "block", width: 0,   blink: "hard",   glow: 5, trail: "scan",  head: 64, tail: 30, maxTrail: 140, pointer: "standard" },
  pixel:    { caret: "bar",   width: 4,   blink: "hard",   glow: 0, trail: "pixel", head: 64, tail: 30, maxTrail: 120, pointer: "pixel" },
  ink:      { caret: "bar",   width: 1.5, blink: "smooth", glow: 0, trail: "taper", head: 56, tail: 24, maxTrail: 160, pointer: "slim" },
  chalk:    { caret: "bar",   width: 2.5, blink: "smooth", glow: 0, trail: "chalk", head: 56, tail: 26, maxTrail: 140, pointer: "standard" },
  hard:     { caret: "bar",   width: 3,   blink: "none",   glow: 0, trail: "cut",   head: 90, tail: 42, maxTrail: 100, pointer: "standard" },
};

export const THEME_CARET: Record<ThemeName, CaretStyleId> = {
  "minimal-dark": "soft", "soft-neutral": "soft", midnight: "soft", "warm-charcoal": "soft",
  nord: "soft", forest: "soft", moonlight: "soft", catppuccin: "soft", gruvbox: "soft",
  dracula: "soft", neumorphic: "soft", "snow-leopard": "soft", "ios-6": "soft",
  "glass-modern": "glow", aero: "glow", "aero-pool": "glow", psychedelia: "glow", void: "glow",
  "neumorphic-dark": "glow",
  retro: "terminal", eva: "terminal", "retroism-dark": "terminal", cassette: "terminal", tactical: "terminal",
  balatro: "pixel", retroism: "pixel",
  marigold: "ink", willow: "ink", durer: "ink", haeckel: "ink", aivazovsky: "ink", lilies: "ink",
  antiquity: "ink", retrofuture: "ink", "nier-beige": "ink",
  blackboard: "chalk",
  brutalist: "hard", braun: "hard", te: "hard", runner: "hard", phantom: "hard", industrial: "hard",
  odyssey: "hard", lookout: "hard",
};

export function caretFor(theme: string | null) {
  const info = THEMES.find((t) => t.name === theme);
  if (!info) return null;
  const id = THEME_CARET[info.name];
  return { id, style: CARET_STYLES[id], accent: info.accent, bg: info.bg };
}

const KEY = "tt-themed-caret";
export const CARET_EVENT = "tt-caret-change";

export function themedCaretEnabled(): boolean {
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}

export function setThemedCaretEnabled(on: boolean): void {
  try {
    if (on) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, "0");
  } catch { /* private mode: the switch still works for this page */ }
  window.dispatchEvent(new Event(CARET_EVENT));
}

/** A mouse or trackpad, where the drawn cursor and pointers are used. */
export const finePointer = () => typeof matchMedia === "function" && matchMedia("(pointer: fine)").matches;
