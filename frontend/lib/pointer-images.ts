// Mouse pointers per theme, as small SVGs (pure, so verify/test-pointers.ts can
// check them). The browser rasterises them to PNG once per theme switch and the
// OS draws them, so they move exactly like the system pointer: no lag, no work
// per frame. Each look is drawn here; diinki's repos ship no pointer sets.
import type { ThemeName } from "./types";

export type PointerKind = "arrow" | "hand" | "text";
export type PointerLook =
  | "standard" | "slim" | "halo" | "pixel" | "analog" | "gilded" | "stripes" | "glass" | "angular" | "chalk";

export const THEME_POINTER: Record<ThemeName, PointerLook> = {
  "minimal-dark": "standard", "soft-neutral": "standard", midnight: "standard", "warm-charcoal": "standard",
  nord: "standard", forest: "standard", moonlight: "standard", catppuccin: "standard", gruvbox: "standard",
  dracula: "standard", neumorphic: "standard", "snow-leopard": "standard", "ios-6": "standard",
  brutalist: "standard", braun: "standard", te: "standard", lookout: "standard", "nier-beige": "slim",
  "glass-modern": "glass", aero: "glass", "aero-pool": "glass",
  psychedelia: "halo", void: "halo", "neumorphic-dark": "halo",
  retro: "pixel", balatro: "pixel", retroism: "pixel", "retroism-dark": "pixel",
  cassette: "analog", industrial: "analog", tactical: "analog",
  antiquity: "gilded", durer: "gilded",
  retrofuture: "stripes",
  eva: "angular", odyssey: "angular", runner: "angular", phantom: "angular",
  blackboard: "chalk",
  marigold: "slim", willow: "slim", haeckel: "slim", aivazovsky: "slim", lilies: "slim",
};

/** The point that clicks, in CSS px from the top left. */
export function hotspot(kind: PointerKind, look: PointerLook): [number, number] {
  const px = look === "pixel" || look === "analog";
  if (kind === "text") return [13, 13];
  if (kind === "hand") return px ? [7, 1] : [10, 2];
  return px ? [1, 1] : [2, 2];
}

export const SIZE = 32;

// --- Shapes (32×32 box, pointer art kept within ~24 px like system pointers) ---

const ARROW = "M2.5 2.5V21.2L7 16.9l3.4 7.4 3.1-1.4-3.4-7.3h6.3Z";
const SLIM = "M2.5 2.5V20.5L6.4 16.6l3.2 7 2-0.9-3.1-6.9h5.4Z";
const ANGULAR = "M2.5 2.5V20L6.6 15.9 10.4 23.4 13 22.1 9.4 14.8h6.2Z";
const HAND =
  "M8.6 3.6c0-1.2.9-2.1 2-2.1s2 .9 2 2.1v7.1c.3-.9 1.1-1.4 2-1.4 1.1 0 2 .9 2 2v.6c.3-.8 1.1-1.3 1.9-1.3 1.1 0 2 .9 2 2v.8" +
  "c.3-.7 1-1.1 1.8-1.1 1.1 0 1.9.9 1.9 2v4.9c0 4-2.6 6.9-6.4 6.9h-2.4c-2.3 0-3.9-.9-5.2-2.8l-4.1-6.1c-.6-.9-.4-2.1.5-2.7" +
  ".9-.6 2-.4 2.7.4l1.3 1.6Z";
const HAND_LINES = "M12.6 10.7v4.6M16.6 11.9v3.6M20.5 13.3v2.4";
const IBEAM =
  "M8.5 3.5h2c1.4 0 2.2.4 2.5.9.3-.5 1.1-.9 2.5-.9h2v2h-1.6c-1.2 0-1.9.6-1.9 1.8V18.7c0 1.2.7 1.8 1.9 1.8H17.5v2h-2" +
  "c-1.4 0-2.2-.4-2.5-.9-.3.5-1.1.9-2.5.9h-2v-2h1.6c1.2 0 1.9-.6 1.9-1.8V7.3c0-1.2-.7-1.8-1.9-1.8H8.5Z";

// Classic pixel pointers: X outline, o fill. One cell = 1 CSS px, so they stay
// crisp at 1x and 2x.
const PIXEL_ARROW = [
  "X", "XX", "XoX", "XooX", "XoooX", "XooooX", "XoooooX", "XooooooX", "XoooooooX", "XooooooooX",
  "XoooooooooX", "XooooooXXXXX", "XoooXooX", "XooX.XooX", "XoX..XooX", "XX....XooX", "X.....XooX",
  ".......XooX", "........XX",
];
const PIXEL_HAND = [
  ".....XX", "....XooX", "....XooX", "....XooX", "....XooXXX", "....XooXooXXX", "....XooXooXooXX",
  ".XX.XooXooXooXoX", "XooXXooooooooXoX", "XoooXoooooooooX", ".XooXoooooooooX", "..XoooooooooooX",
  "..XooooooooooX", "...XoooooooooX", "...XooooooooX", "....XoooooooX", "....XoooooooX", "....XXXXXXXXX",
];
const PIXEL_IBEAM = [
  "XXX.XXX", "XoooooX", "XXXoXXX", "..XoX", "..XoX", "..XoX", "..XoX", "..XoX", "..XoX", "..XoX", "..XoX",
  "..XoX", "..XoX", "..XoX", "XXXoXXX", "XoooooX", "XXX.XXX",
];

// --- Colour helpers ---

function rgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const f = h.length === 3 ? h.split("").map((c) => c + c).join("") : h.slice(0, 6);
  return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16)) as [number, number, number];
}
/** Blend `a` toward `b` by t (0..1). */
export function mix(a: string, b: string, t: number): string {
  const x = rgb(a), y = rgb(b);
  return "#" + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, "0")).join("");
}

/** Black or white, whichever stands out more from the fill: the pointer's ring,
 *  so it reads on any background, including a button in the accent colour. */
export function outlineFor(fill: string): string {
  const [r, g, b] = rgb(fill).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (l + 0.05) / 0.05 >= 1.05 / (l + 0.05) ? "#000000" : "#ffffff";
}

// --- Drawing ---

function pixels(rows: string[], ox: number, oy: number, fill: string, line: string, scan = false): string {
  const out: string[] = [];
  rows.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const c = row[x];
      let n = 1;
      while (row[x + n] === c) n++;
      if (c === "X" || c === "o") {
        const dim = scan && c === "o" && y % 3 === 2 ? ' opacity="0.55"' : "";
        out.push(`<rect x="${ox + x}" y="${oy + y}" width="${n}" height="1" fill="${c === "X" ? line : fill}"${dim}/>`);
      }
      x += n;
    }
  });
  return `<g shape-rendering="crispEdges">${out.join("")}</g>`;
}

const glyph = (kind: PointerKind, look: PointerLook) =>
  kind === "text" ? IBEAM : kind === "hand" ? HAND : look === "slim" || look === "gilded" ? SLIM : look === "angular" ? ANGULAR : ARROW;

/** The SVG for one pointer: `accent` fills it, `outline` (see outlineFor) rings it. */
export function pointerSvg(kind: PointerKind, look: PointerLook, accent: string, outline: string): string {
  const open = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">`;
  const close = "</svg>";

  if (look === "pixel" || look === "analog") {
    const rows = kind === "text" ? PIXEL_IBEAM : kind === "hand" ? PIXEL_HAND : PIXEL_ARROW;
    const [ox, oy] = kind === "text" ? [10, 5] : [1, 1];
    const art = pixels(rows, ox, oy, accent, outline, look === "analog");
    if (look === "pixel") return open + art + close;
    // Analog: amber phosphor with scanlines and a soft glow, like an old CRT.
    return open +
      `<defs><filter id="g" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="1.4"/></filter></defs>` +
      `<g filter="url(#g)" opacity="0.55">${pixels(rows, ox, oy, accent, accent)}</g>` + art + close;
  }

  const d = glyph(kind, look);
  const lines = kind === "hand" ? `<path d="${HAND_LINES}" fill="none" stroke="${outline}" stroke-width="1" stroke-linecap="round" opacity="0.6"/>` : "";
  const join = look === "angular" ? "miter" : "round";
  const ring = (fill: string, stroke = outline, w = 2.6) =>
    `<path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="${w}" stroke-linejoin="${join}" paint-order="stroke"/>`;

  switch (look) {
    case "halo":
      return open +
        `<defs><filter id="h" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="1.6"/></filter></defs>` +
        `<path d="${d}" fill="${accent}" opacity="0.7" filter="url(#h)"/>` + ring(accent) + lines + close;
    case "glass": {
      // Aero: a glossy pane, light at the top, the accent below, a sheen on the upper half.
      const edge = mix(accent, "#000000", 0.45);
      return open +
        `<defs><linearGradient id="f" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="${accent}"/></linearGradient>` +
        `<clipPath id="c"><path d="${d}"/></clipPath></defs>` +
        ring("url(#f)", edge, 2.6) +
        `<rect x="0" y="0" width="32" height="11" fill="#ffffff" opacity="0.35" clip-path="url(#c)"/>` + lines + close;
    }
    case "gilded": {
      // Gold leaf: light to deep gold, with a small four-point star at the tail.
      const deep = mix(accent, "#000000", 0.35), light = mix(accent, "#ffffff", 0.45);
      const star = kind === "arrow"
        ? `<path d="M19 18.5l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9Z" fill="${light}" stroke="${outline}" stroke-width="0.6" paint-order="stroke"/>`
        : "";
      return open +
        `<defs><linearGradient id="f" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${light}"/><stop offset=".55" stop-color="${accent}"/><stop offset="1" stop-color="${deep}"/></linearGradient></defs>` +
        ring("url(#f)") + lines + star + close;
    }
    case "stripes": {
      // 70s sunset bands across the shape.
      const bands = [accent, mix(accent, "#ff9b5e", 0.55), mix(accent, "#c2185b", 0.5)];
      return open +
        `<defs><clipPath id="c"><path d="${d}"/></clipPath></defs>` + ring(accent) +
        `<g clip-path="url(#c)"><rect x="0" y="13" width="32" height="4" fill="${bands[1]}"/><rect x="0" y="17" width="32" height="15" fill="${bands[2]}"/></g>` +
        `<path d="${d}" fill="none" stroke="${outline}" stroke-width="1" stroke-linejoin="round"/>` + lines + close;
    }
    case "chalk":
      // Rough chalk edges: the outline is wobbled by noise.
      return open +
        `<defs><filter id="k" x="-10%" y="-10%" width="120%" height="120%"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="3"/>` +
        `<feDisplacementMap in="SourceGraphic" scale="1.6"/></filter></defs>` +
        `<g filter="url(#k)">${ring(accent)}</g>` + lines + close;
    case "angular":
      return open + ring(accent, outline, 2.8) +
        lines + close;
    default:
      return open + ring(accent) + lines + close;
  }
}
