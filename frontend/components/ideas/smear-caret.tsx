"use client";

// Cursor smear for textareas, after collab-hub's source editor (web/editor.js,
// `smearCursor`): when the caret moves it stretches toward the new spot and
// glides in behind it, like Neovide, fading out along the tail. The native caret
// is left alone; only the moving trail is drawn, and the canvas is cleared once
// it lands. A move to or from a spot outside the visible box, or reduced motion,
// just moves. The motion itself is in lib/utils/smear.ts.
//
// collab-hub reads CodeMirror's cursor element; a <textarea> has none, so the
// caret position is measured with an off-screen mirror div instead, and only
// when it can have changed (input, selection change, scroll). The animation
// loop runs only while a trail is in flight.

import { useEffect, useRef, type RefObject } from "react";
import { hull, rest, step, type Corner, type Pt, type Tune } from "@/lib/utils/smear";
import { CARET_EVENT, caretFor, finePointer, themedCaretEnabled, type CaretStyle } from "@/lib/caret-styles";

const MIRRORED = [
  "boxSizing", "width", "height", "overflowX", "overflowY",
  "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "borderStyle",
  "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
  "fontStyle", "fontVariant", "fontWeight", "fontStretch", "fontSize", "fontSizeAdjust",
  "lineHeight", "fontFamily", "textAlign", "textTransform", "textIndent",
  "textDecoration", "letterSpacing", "wordSpacing", "tabSize", "whiteSpace", "wordBreak", "overflowWrap",
] as const;

let mirror: HTMLDivElement | null = null;

/** Caret box (x, y, height) in the textarea's own box, accounting for its scroll. */
function caretBox(el: HTMLTextAreaElement, pos: number) {
  if (!mirror) {
    mirror = document.createElement("div");
    mirror.setAttribute("aria-hidden", "true");
    document.body.appendChild(mirror);
  }
  const cs = getComputedStyle(el);
  const s = mirror.style;
  for (const p of MIRRORED) (s as unknown as Record<string, string>)[p] = cs[p as keyof CSSStyleDeclaration] as string;
  s.position = "absolute";
  s.visibility = "hidden";
  s.top = "0";
  s.left = "-9999px";
  s.whiteSpace = "pre-wrap";
  s.overflowWrap = "break-word";
  s.overflow = "hidden";
  s.width = `${el.offsetWidth}px`;
  s.height = "auto";

  // A one-character marker at the caret: an inline span's offsetTop/Height
  // is its content area, which is exactly where the browser draws the caret
  // (the line's half-leading is already excluded).
  mirror.textContent = el.value.substring(0, pos);
  const marker = document.createElement("span");
  marker.textContent = "\u200b";
  mirror.appendChild(marker);
  mirror.appendChild(document.createTextNode(el.value.substring(pos) || "."));

  // offsetTop/Left are measured from inside the mirror's border; the canvas
  // sits at the textarea's border edge.
  return {
    x: marker.offsetLeft + el.clientLeft - el.scrollLeft,
    y: marker.offsetTop + el.clientTop - el.scrollTop,
    h: marker.offsetHeight || parseFloat(cs.fontSize) * 1.2,
  };
}

export function SmearCaret({
  textareaRef,
  color,
}: {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** Trail colour; defaults to the textarea's caret colour (or the theme's). */
  color?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const caretRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = textareaRef.current;
    const canvas = canvasRef.current;
    const mark = caretRef.current;
    if (!el || !canvas || !mark) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let at: Corner[] | null = null; // the trail's corners
    let to: Pt[] | null = null; // the caret's corners
    let frame = 0;
    let last = 0;
    let look = 0;
    let fill = "#888";
    // The theme's style, or null for the plain cursor and trail.
    let style: CaretStyle | null = null;
    let accent = "";
    let drawn = false; // drawing our own resting caret (fine pointer only)
    let tune: Tune = {};

    const configure = () => {
      const themed = themedCaretEnabled() ? caretFor(document.documentElement.getAttribute("data-theme")) : null;
      style = themed?.style ?? null;
      accent = themed?.accent ?? "";
      drawn = !!style && finePointer();
      tune = style ? { head: style.head, tail: style.tail, maxTrail: style.maxTrail } : {};
      mark.dataset.blink = style?.blink ?? "none";
      mark.style.boxShadow = style?.glow ? `0 0 ${style.glow}px ${accent}` : "";
      // A block sits over the letter, so it is see-through; the blink keyframes read the same value.
      mark.style.setProperty("--tt-caret-on", style?.caret === "block" ? "0.55" : "1");
      // Native caret: hidden while ours is shown (set in retarget), theme colour on touch.
      el.style.caretColor = style && !drawn ? accent : "";
      if (!drawn) mark.style.display = "none";
    };

    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };

    const draw = () => {
      if (!at || !to) return;
      const dpr = devicePixelRatio || 1;
      const w = Math.round(el.offsetWidth * dpr), h = Math.round(el.offsetHeight * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        canvas.style.width = `${el.offsetWidth}px`;
        canvas.style.height = `${el.offsetHeight}px`;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalCompositeOperation = "source-over";
      ctx.clearRect(0, 0, w, h);

      const trail = style?.trail ?? "fade";
      const hx = to.reduce((s, p) => s + p[0], 0) / 4, hy = to.reduce((s, p) => s + p[1], 0) / 4;
      let pts = at.map((c) => [c.x, c.y] as Pt);
      if (trail === "taper") pts = taper(pts, hx, hy);
      if (trail === "pixel") pts = pts.map(([x, y]) => [Math.round(x / 3) * 3, Math.round(y / 3) * 3] as Pt);
      const shape = hull(pts);
      ctx.beginPath();
      shape.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fillStyle = ctx.strokeStyle = fill;
      ctx.lineJoin = trail === "pixel" || trail === "cut" ? "miter" : "round";
      ctx.lineWidth = trail === "pixel" || trail === "cut" ? 0 : 1; // 1 softens the points of a stretched shape
      if (style?.glow) {
        ctx.shadowBlur = style.glow;
        ctx.shadowColor = fill;
      }
      ctx.fill();
      if (ctx.lineWidth) ctx.stroke();
      ctx.shadowBlur = 0;

      // Fade the tail: keep the shape only as strongly as a gradient allows,
      // faint at the far end and solid at the caret. Works with any CSS colour.
      const tail = shape.reduce((a, b) => (Math.hypot(b[0] - hx, b[1] - hy) > Math.hypot(a[0] - hx, a[1] - hy) ? b : a));
      const fade = ctx.createLinearGradient(tail[0], tail[1], hx, hy);
      for (const [stop, alpha] of FADES[trail]) fade.addColorStop(stop, `rgba(0,0,0,${alpha})`);
      ctx.globalCompositeOperation = "destination-in";
      ctx.fillStyle = fade;
      ctx.fillRect(0, 0, el.offsetWidth, el.offsetHeight);
      const texture = trail === "chalk" ? chalkPattern(ctx) : trail === "scan" ? scanPattern(ctx) : null;
      if (texture) {
        ctx.fillStyle = texture;
        ctx.fillRect(0, 0, el.offsetWidth, el.offsetHeight);
      }
    };

    const tick = (now: number) => {
      const dt = last ? Math.min(50, Math.max(0, now - last)) : 16.7;
      last = now;
      frame = 0;
      if (!at || !to || step(at, to, dt, tune)) return stop();
      draw();
      frame = requestAnimationFrame(tick);
    };

    const hideMark = () => {
      mark.style.display = "none";
      // If the native caret shows instead (scrolled half out), it is still the theme's colour.
      el.style.caretColor = style ? accent : "";
    };

    const retarget = () => {
      if (document.activeElement !== el || el.selectionStart !== el.selectionEnd) {
        at = to = null;
        hideMark();
        return stop();
      }
      const r = caretBox(el, el.selectionEnd ?? 0);
      const cs = getComputedStyle(el);
      const w = style?.caret === "block" ? parseFloat(cs.fontSize) * 0.6 : style?.width ?? 2.2;
      const target: Pt[] = [[r.x, r.y], [r.x + w, r.y], [r.x + w, r.y + r.h], [r.x, r.y + r.h]];
      to = target;
      if (color) {
        canvas.style.color = color;
        fill = getComputedStyle(canvas).color;
      } else if (style) {
        fill = accent;
      } else {
        fill = cs.caretColor && cs.caretColor !== "auto" ? cs.caretColor : cs.color;
      }
      // Only a move between two spots inside the visible box smears.
      const W = el.clientWidth, H = el.clientHeight;
      const seen = ([x, y]: Pt) => x >= 0 && y >= 0 && x <= W && y <= H + 1;

      // Our resting caret moves in this same frame, so it never lags the text.
      // Judged by its left edge, so a block at the end of a full line still shows
      // (trimmed to the box) instead of flipping to the native bar.
      if (drawn && seen([r.x, r.y]) && seen([r.x, r.y + r.h])) {
        const m = mark.style;
        m.display = "block";
        m.transform = `translate(${r.x}px, ${r.y}px)`;
        m.width = `${Math.max(1.5, Math.min(w, W - r.x))}px`;
        m.height = `${r.h}px`;
        m.backgroundColor = fill;
        el.style.caretColor = "transparent";
        for (const a of mark.getAnimations()) a.currentTime = 0; // solid while typing, then blink
      } else {
        hideMark();
      }

      const far = at !== null && at.some((p, i) => Math.abs(p.x - target[i][0]) + Math.abs(p.y - target[i][1]) > 1);
      const corners = at?.map((c) => [c.x, c.y] as Pt) ?? [];
      if (!far || ![...corners, ...target].every(seen) || matchMedia("(prefers-reduced-motion: reduce)").matches) {
        at = rest(target);
        return stop();
      }
      // Already gliding: the loop picks up the new target and keeps its speed.
      // Otherwise start now, in this frame, rather than one frame behind the caret.
      if (!frame) {
        last = 0;
        tick(performance.now());
      }
    };

    // Measure a frame after the browser has applied the edit/selection.
    const schedule = () => {
      cancelAnimationFrame(look);
      look = requestAnimationFrame(retarget);
    };
    const onSelection = () => {
      if (document.activeElement === el) schedule();
    };
    const restyle = () => {
      configure();
      at = null; // land at once in the new look
      schedule();
    };

    configure();
    const themeWatch = new MutationObserver(restyle);
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    window.addEventListener(CARET_EVENT, restyle);
    el.addEventListener("input", schedule);
    el.addEventListener("keydown", schedule);
    el.addEventListener("pointerdown", schedule); // a click moves the caret on press, not release
    el.addEventListener("pointerup", schedule);
    el.addEventListener("scroll", schedule);
    el.addEventListener("focus", schedule);
    el.addEventListener("blur", schedule);
    document.addEventListener("selectionchange", onSelection);
    schedule();

    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(look);
      themeWatch.disconnect();
      window.removeEventListener(CARET_EVENT, restyle);
      el.removeEventListener("input", schedule);
      el.removeEventListener("keydown", schedule);
      el.removeEventListener("pointerdown", schedule);
      el.removeEventListener("pointerup", schedule);
      el.removeEventListener("scroll", schedule);
      el.removeEventListener("focus", schedule);
      el.removeEventListener("blur", schedule);
      document.removeEventListener("selectionchange", onSelection);
      el.style.caretColor = "";
    };
  }, [textareaRef, color]);

  return (
    <>
      <canvas ref={canvasRef} aria-hidden="true" className="pointer-events-none absolute left-0 top-0" />
      <div ref={caretRef} aria-hidden="true" className="tt-caret pointer-events-none absolute left-0 top-0" style={{ display: "none" }} />
    </>
  );
}

/** Alpha along the trail, tail (0) to caret (1), per trail look. */
const FADES: Record<CaretStyle["trail"], [number, number][]> = {
  fade: [[0, 0.05], [1, 0.85]],
  taper: [[0, 0], [0.5, 0.35], [1, 0.9]],
  chalk: [[0, 0.1], [1, 0.8]],
  scan: [[0, 0.05], [1, 0.85]],
  pixel: [[0, 0.15], [0.33, 0.15], [0.33, 0.4], [0.66, 0.4], [0.66, 0.7], [1, 0.7]],
  cut: [[0, 0], [0.4, 0], [0.4, 0.85], [1, 0.85]],
};

/** A pen stroke: the two corners furthest behind pinch together, so the tail tapers. */
function taper(pts: Pt[], hx: number, hy: number): Pt[] {
  const order = pts.map((p, i) => [Math.hypot(p[0] - hx, p[1] - hy), i] as const).sort((a, b) => b[0] - a[0]);
  const [a, b] = [order[0][1], order[1][1]];
  const mx = (pts[a][0] + pts[b][0]) / 2, my = (pts[a][1] + pts[b][1]) / 2;
  return pts.map((p, i) => (i === a || i === b ? [mx + (p[0] - mx) * 0.3, my + (p[1] - my) * 0.3] : p));
}

let chalk: CanvasPattern | null = null;
let scan: CanvasPattern | null = null;

/** Dusty, uneven grain (made once): the trail looks drawn with chalk. */
function chalkPattern(ctx: CanvasRenderingContext2D) {
  if (chalk) return chalk;
  const c = document.createElement("canvas");
  c.width = c.height = 48;
  const g = c.getContext("2d")!;
  for (let y = 0; y < 48; y += 2) {
    for (let x = 0; x < 48; x += 2) {
      g.fillStyle = `rgba(0,0,0,${0.2 + Math.random() * 0.8})`;
      g.fillRect(x, y, 2, 2);
    }
  }
  return (chalk = ctx.createPattern(c, "repeat"));
}

/** CRT scanlines: every third pixel row dimmed. */
function scanPattern(ctx: CanvasRenderingContext2D) {
  if (scan) return scan;
  const c = document.createElement("canvas");
  c.width = 1;
  c.height = 3;
  const g = c.getContext("2d")!;
  g.fillStyle = "#000";
  g.fillRect(0, 0, 1, 2);
  g.fillStyle = "rgba(0,0,0,0.4)";
  g.fillRect(0, 2, 1, 1);
  return (scan = ctx.createPattern(c, "repeat"));
}
