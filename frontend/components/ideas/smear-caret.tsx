"use client";

// Cursor smear for textareas, ported from collab-hub's source editor
// (web/editor.js, `smearCursor`): when the caret moves it stretches toward the
// new spot and snaps in behind it, like Neovide. The corners leading the move
// catch up fast and the trailing ones slowly. The native caret is left alone;
// only the moving trail is drawn, and the canvas is cleared once it lands.
// A move to or from a spot outside the visible box, or reduced motion, just moves.
//
// collab-hub reads CodeMirror's cursor element; a <textarea> has none, so the
// caret position is measured with an off-screen mirror div instead, and only
// when it can have changed (input, selection change, scroll). The animation
// loop runs only while a trail is in flight.

import { useEffect, useRef, type RefObject } from "react";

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

type Pt = [number, number];

export function SmearCaret({
  textareaRef,
  color,
}: {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** Trail colour; defaults to the textarea's caret colour. */
  color?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const el = textareaRef.current;
    const canvas = canvasRef.current;
    if (!el || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let at: Pt[] | null = null; // the trail's corners (TL, TR, BR, BL)
    let to: Pt[] | null = null; // the caret's corners
    let frame = 0;
    let last = 0;
    let look = 0;
    let fill = "#888";

    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };

    const draw = () => {
      if (!at) return;
      const dpr = devicePixelRatio || 1;
      const w = Math.round(el.offsetWidth * dpr), h = Math.round(el.offsetHeight * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        canvas.style.width = `${el.offsetWidth}px`;
        canvas.style.height = `${el.offsetHeight}px`;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = fill;
      ctx.beginPath();
      at.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fill();
    };

    const tick = (now: number) => {
      const dt = last ? Math.min(50, now - last) : 16.7;
      last = now;
      if (!at || !to) return stop();
      const target = to;
      const mid = (q: Pt[]): Pt => [(q[0][0] + q[2][0]) / 2, (q[0][1] + q[2][1]) / 2];
      const [ax, ay] = mid(at), [tx, ty] = mid(target), dx = tx - ax, dy = ty - ay, len = Math.hypot(dx, dy) || 1;
      // how far each corner leads in the direction of travel, -1 (trailing) … 1 (leading)
      const lead = target.map(([x, y]) => ((x - tx) * dx + (y - ty) * dy) / len);
      const span = Math.max(...lead.map(Math.abs)) || 1;
      let rest = 0;
      at.forEach((p, i) => {
        const k = 0.5 + 0.2 * (lead[i] / span); // 0.3 trailing … 0.7 leading (per 60 Hz frame)
        const f = 1 - Math.pow(1 - k, dt / 16.7);
        p[0] += (target[i][0] - p[0]) * f;
        p[1] += (target[i][1] - p[1]) * f;
        rest = Math.max(rest, Math.abs(target[i][0] - p[0]), Math.abs(target[i][1] - p[1]));
      });
      if (rest < 0.5) {
        at = target.map((p) => [p[0], p[1]] as Pt);
        return stop();
      }
      draw();
      frame = requestAnimationFrame(tick);
    };

    const retarget = () => {
      if (document.activeElement !== el || el.selectionStart !== el.selectionEnd) {
        at = to = null;
        return stop();
      }
      const r = caretBox(el, el.selectionEnd ?? 0);
      const w = 2;
      const target: Pt[] = [[r.x, r.y], [r.x + w, r.y], [r.x + w, r.y + r.h], [r.x, r.y + r.h]];
      to = target;
      const cs = getComputedStyle(el);
      if (color) {
        canvas.style.color = color;
        fill = getComputedStyle(canvas).color;
      } else {
        fill = cs.caretColor && cs.caretColor !== "auto" ? cs.caretColor : cs.color;
      }
      // Only a move between two spots inside the visible box smears.
      const W = el.clientWidth, H = el.clientHeight;
      const seen = ([x, y]: Pt) => x >= 0 && y >= 0 && x <= W && y <= H + 1;
      const far = at !== null && at.some((p, i) => Math.abs(p[0] - target[i][0]) + Math.abs(p[1] - target[i][1]) > 1);
      if (!far || !at || ![...at, ...target].every(seen) || matchMedia("(prefers-reduced-motion: reduce)").matches) {
        at = target.map((p) => [p[0], p[1]] as Pt);
        return stop();
      }
      if (!frame) {
        last = 0;
        frame = requestAnimationFrame(tick);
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

    el.addEventListener("input", schedule);
    el.addEventListener("keydown", schedule);
    el.addEventListener("pointerup", schedule);
    el.addEventListener("scroll", schedule);
    el.addEventListener("focus", schedule);
    el.addEventListener("blur", schedule);
    document.addEventListener("selectionchange", onSelection);
    schedule();

    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(look);
      el.removeEventListener("input", schedule);
      el.removeEventListener("keydown", schedule);
      el.removeEventListener("pointerup", schedule);
      el.removeEventListener("scroll", schedule);
      el.removeEventListener("focus", schedule);
      el.removeEventListener("blur", schedule);
      document.removeEventListener("selectionchange", onSelection);
    };
  }, [textareaRef, color]);

  return <canvas ref={canvasRef} aria-hidden="true" className="pointer-events-none absolute left-0 top-0" />;
}
