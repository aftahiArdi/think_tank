"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getStroke } from "perfect-freehand";
import { Eraser, Hand, Highlighter, Maximize2, PenTool, Redo2, Trash2, Undo2, X } from "lucide-react";
import { haptics } from "@/lib/haptics";
import {
  canSave, exportScale, fitView, isDraft, pinchView, straighten, toPage, visibleStrokes,
  type Op, type Point, type Size, type Stroke, type Tool, type View,
} from "@/lib/utils/ink";

interface SketchPadProps {
  open: boolean;
  onClose: () => void;
  onSave: (blob: Blob) => void;
}

const COLORS = ["#f5f5f5", "#ef4444", "#f97316", "#eab308", "#22c55e", "#3b82f6", "#a855f7", "#ec4899"];
const SIZES = [2.5, 5, 10, 18];
const PAPER = "#111111";
const DRAFT_KEY = "tt-sketch-draft";
const PEN_KEY = "tt-sketch-pen-only";
const HOLD_MS = 550;

const paths = new WeakMap<Stroke, Path2D>();

function outline(s: Stroke, done: boolean): Path2D {
  const cached = done ? paths.get(s) : undefined;
  if (cached) return cached;
  const size = s.tool === "pen" ? s.size * 1.4 : s.size * 4;
  const pts = getStroke(s.points, {
    size,
    thinning: s.tool === "pen" ? 0.62 : 0,
    smoothing: 0.55,
    streamline: s.tool === "pen" ? 0.32 : 0.4,
    simulatePressure: s.tool === "pen" && !s.pen,
    last: done,
  });
  const path = new Path2D();
  if (pts.length) {
    path.moveTo(pts[0][0], pts[0][1]);
    for (let i = 0; i < pts.length; i++) {
      const [x, y] = pts[i];
      const [nx, ny] = pts[(i + 1) % pts.length];
      path.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
    }
    path.closePath();
  }
  if (done) paths.set(s, path);
  return path;
}

function paint(ctx: CanvasRenderingContext2D, s: Stroke, done: boolean) {
  ctx.globalCompositeOperation = s.tool === "eraser" ? "destination-out" : "source-over";
  ctx.globalAlpha = s.tool === "marker" ? 0.38 : 1;
  ctx.fillStyle = s.color;
  ctx.fill(outline(s, done));
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
}

/** Point a canvas context at the page, clipped to it. */
function aim(ctx: CanvasRenderingContext2D, v: View, page: Size, dpr: number) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.setTransform(dpr * v.scale, 0, 0, dpr * v.scale, dpr * v.x, dpr * v.y);
  ctx.beginPath();
  ctx.rect(0, 0, page.w, page.h);
  ctx.clip();
}

type Active = { id: number; type: string; stroke: Stroke; snapped: boolean; anchor: Point };
type Gesture = { start: View; ids: [number, number]; from: [Point, Point]; at: number; moved: boolean; fingers: number };

export function SketchPad({ open, onClose, onSave }: SketchPadProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const paperRef = useRef<HTMLDivElement>(null);
  const inkRef = useRef<HTMLCanvasElement>(null);
  const liveRef = useRef<HTMLCanvasElement>(null);

  const ops = useRef<Op[]>([]);
  const redone = useRef<Op[]>([]);
  const page = useRef<Size | null>(null);
  const view = useRef<View>({ scale: 1, x: 0, y: 0 });
  const baked = useRef<View>({ scale: 1, x: 0, y: 0 });
  const fitted = useRef(true);
  const active = useRef<Active | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const touches = useRef(new Map<number, Point>());
  const frame = useRef(0);
  const hold = useRef(0);

  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState(COLORS[0]);
  const [size, setSize] = useState(SIZES[1]);
  const [penOnly, setPenOnly] = useState(false);
  const penOnlyRef = useRef(false);
  const [ui, setUi] = useState({ undo: false, redo: false, save: false, clear: false, zoomed: false });

  const sync = useCallback(() => {
    setUi({
      undo: ops.current.length > 0,
      redo: redone.current.length > 0,
      save: canSave(ops.current),
      clear: visibleStrokes(ops.current).length > 0,
      zoomed: !fitted.current,
    });
  }, []);

  const choosePenOnly = useCallback((on: boolean) => {
    penOnlyRef.current = on;
    setPenOnly(on);
    try { localStorage.setItem(PEN_KEY, on ? "1" : "0"); } catch { /* storage unavailable */ }
  }, []);

  const keep = useCallback(() => {
    try {
      if (!ops.current.length) localStorage.removeItem(DRAFT_KEY);
      else localStorage.setItem(DRAFT_KEY, JSON.stringify({ page: page.current, ops: ops.current }));
    } catch { /* too large or unavailable: the drawing is still in memory */ }
  }, []);

  /** Move the paper, and slide the already drawn ink along with it. */
  const place = useCallback(() => {
    const p = page.current, paper = paperRef.current;
    if (!p || !paper) return;
    const v = view.current, b = baked.current;
    paper.style.transform = `translate(${v.x}px, ${v.y}px)`;
    paper.style.width = `${p.w * v.scale}px`;
    paper.style.height = `${p.h * v.scale}px`;
    const s = v.scale / b.scale;
    const moved = s === 1 && v.x === b.x && v.y === b.y ? "" : `translate(${v.x - b.x * s}px, ${v.y - b.y * s}px) scale(${s})`;
    for (const c of [inkRef.current, liveRef.current]) if (c) c.style.transform = moved;
  }, []);

  /** Redraw every stroke sharply for the current view. */
  const bake = useCallback(() => {
    const ink = inkRef.current, live = liveRef.current, p = page.current;
    if (!ink || !live || !p) return;
    baked.current = { ...view.current };
    const dpr = window.devicePixelRatio || 1;
    const ctx = ink.getContext("2d")!;
    ctx.save();
    aim(ctx, baked.current, p, dpr);
    for (const s of visibleStrokes(ops.current)) paint(ctx, s, true);
    ctx.restore();
    live.getContext("2d")!.clearRect(0, 0, live.width, live.height);
    place();
  }, [place]);

  const drawLive = useCallback(() => {
    frame.current = 0;
    const a = active.current, p = page.current;
    // The eraser works straight on the ink; pens draw on the layer above.
    const canvas = a?.stroke.tool === "eraser" ? inkRef.current : liveRef.current;
    if (!a || !p || !canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const ctx = canvas.getContext("2d")!;
    ctx.save();
    if (a.stroke.tool !== "eraser") aim(ctx, baked.current, p, dpr);
    else {
      const v = baked.current;
      ctx.setTransform(dpr * v.scale, 0, 0, dpr * v.scale, dpr * v.x, dpr * v.y);
    }
    paint(ctx, a.stroke, false);
    ctx.restore();
  }, []);

  const schedule = useCallback(() => {
    if (!frame.current) frame.current = requestAnimationFrame(drawLive);
  }, [drawLive]);

  const cancelStroke = useCallback(() => {
    window.clearTimeout(hold.current);
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    if (!active.current) return;
    active.current = null;
    bake();
  }, [bake]);

  const finishStroke = useCallback(() => {
    const a = active.current;
    if (!a) return;
    window.clearTimeout(hold.current);
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    active.current = null;
    ops.current = [...ops.current, a.stroke];
    redone.current = [];
    const ink = inkRef.current, live = liveRef.current, p = page.current;
    if (a.stroke.tool === "eraser") bake();
    else if (ink && live && p) {
      const ctx = ink.getContext("2d")!;
      ctx.save();
      const v = baked.current, dpr = window.devicePixelRatio || 1;
      ctx.setTransform(dpr * v.scale, 0, 0, dpr * v.scale, dpr * v.x, dpr * v.y);
      ctx.beginPath(); ctx.rect(0, 0, p.w, p.h); ctx.clip();
      paint(ctx, a.stroke, true);
      ctx.restore();
      live.getContext("2d")!.clearRect(0, 0, live.width, live.height);
    }
    keep();
    sync();
  }, [bake, keep, sync]);

  const step = useCallback((back: boolean) => {
    const from = back ? ops : redone, to = back ? redone : ops;
    const op = from.current[from.current.length - 1];
    if (!op) return;
    from.current = from.current.slice(0, -1);
    to.current = [...to.current, op];
    haptics.tap();
    bake();
    keep();
    sync();
  }, [bake, keep, sync]);

  const refit = useCallback(() => {
    const stage = stageRef.current;
    if (!stage || !page.current) return;
    fitted.current = true;
    view.current = fitView(page.current, { w: stage.clientWidth, h: stage.clientHeight });
    bake();
    sync();
  }, [bake, sync]);

  // Set up the paper once the layout has a size, and again when the iPad turns.
  useEffect(() => {
    const stage = stageRef.current;
    if (!open || !stage) return;
    try { penOnlyRef.current = localStorage.getItem(PEN_KEY) === "1"; } catch { /* storage unavailable */ }
    if (!ops.current.length) {
      page.current = null;
      try {
        const d: unknown = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null");
        if (isDraft(d)) { page.current = d.page; ops.current = d.ops; }
      } catch { /* damaged draft */ }
    }
    const layout = () => {
      const w = stage.clientWidth, h = stage.clientHeight;
      if (!w || !h) return;
      const dpr = window.devicePixelRatio || 1;
      for (const c of [inkRef.current, liveRef.current]) {
        if (!c) continue;
        c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
        c.style.width = `${w}px`; c.style.height = `${h}px`;
      }
      if (!ops.current.length || !page.current) page.current = { w, h };
      setPenOnly(penOnlyRef.current);
      refit();
    };
    const watch = new ResizeObserver(layout);
    watch.observe(stage);
    // Stops Scribble, the magnifier and page scrolling from stealing the pencil.
    const block = (e: TouchEvent) => e.preventDefault();
    stage.addEventListener("touchstart", block, { passive: false });
    stage.addEventListener("touchmove", block, { passive: false });
    const fingers = touches.current;
    return () => {
      watch.disconnect();
      stage.removeEventListener("touchstart", block);
      stage.removeEventListener("touchmove", block);
      window.clearTimeout(hold.current);
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      active.current = null;
      gesture.current = null;
      fingers.clear();
    };
  }, [open, refit]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") { e.preventDefault(); step(!e.shiftKey); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, step]);

  const screenPoint = (e: { clientX: number; clientY: number }) => {
    const r = stageRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const inkPoint = (e: { clientX: number; clientY: number; pressure: number }, pen: boolean) => {
    const s = screenPoint(e), p = toPage(view.current, s.x, s.y);
    const round = (n: number) => Math.round(n * 10) / 10;
    return [round(p.x), round(p.y), pen ? Math.round(Math.max(0.05, e.pressure) * 100) / 100 : 0.5];
  };

  const armHold = (a: Active) => {
    window.clearTimeout(hold.current);
    if (a.stroke.tool === "eraser" || a.snapped) return;
    hold.current = window.setTimeout(() => {
      if (active.current !== a) return;
      const line = straighten(a.stroke.points);
      if (line === a.stroke.points) return;
      a.stroke.points = line;
      a.snapped = true;
      haptics.tap();
      schedule();
    }, HOLD_MS);
  };

  const begin = (e: React.PointerEvent) => {
    const pen = e.pointerType === "pen";
    const stroke: Stroke = { tool, color, size, pen, points: [inkPoint(e.nativeEvent, pen)] };
    const a: Active = { id: e.pointerId, type: e.pointerType, stroke, snapped: false, anchor: screenPoint(e) };
    active.current = a;
    armHold(a);
    schedule();
  };

  const onDown = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    if (e.pointerType === "touch") {
      touches.current.set(e.pointerId, screenPoint(e));
      if (active.current && active.current.type !== "touch") return; // a resting palm
      const n = touches.current.size;
      if (n === 1) { if (!penOnlyRef.current) begin(e); return; }
      cancelStroke();
      if (n === 2) {
        const ids = [...touches.current.keys()] as [number, number];
        const from = [...touches.current.values()] as [Point, Point];
        gesture.current = { start: { ...view.current }, ids, from, at: performance.now(), moved: false, fingers: 2 };
      } else if (gesture.current) gesture.current.fingers = n;
      return;
    }
    // The first touch of a stylus turns finger drawing off, so a palm can't mark the page.
    if (e.pointerType === "pen") {
      let chosen: string | null = null;
      try { chosen = localStorage.getItem(PEN_KEY); } catch { /* storage unavailable */ }
      if (chosen === null) choosePenOnly(true);
      if (active.current?.type === "touch") cancelStroke();
      if (gesture.current) { gesture.current = null; bake(); }
    }
    if (!active.current) begin(e);
  };

  const onMove = (e: React.PointerEvent) => {
    if (e.pointerType === "touch" && touches.current.has(e.pointerId)) {
      touches.current.set(e.pointerId, screenPoint(e));
      const g = gesture.current, p = page.current, stage = stageRef.current;
      if (g && p && stage) {
        const a = touches.current.get(g.ids[0]), b = touches.current.get(g.ids[1]);
        if (!a || !b) return;
        const travel = Math.max(Math.hypot(a.x - g.from[0].x, a.y - g.from[0].y), Math.hypot(b.x - g.from[1].x, b.y - g.from[1].y));
        if (!g.moved && travel < 10) return;
        g.moved = true;
        const min = fitView(p, { w: stage.clientWidth, h: stage.clientHeight }).scale * 0.5;
        view.current = pinchView(g.start, g.from, [a, b], min);
        fitted.current = false;
        place();
        return;
      }
    }
    const a = active.current;
    if (!a || e.pointerId !== a.id) return;
    e.preventDefault();
    const here = screenPoint(e);
    if (Math.hypot(here.x - a.anchor.x, here.y - a.anchor.y) > 5) { a.anchor = here; armHold(a); }
    // Coalesced events carry every Pencil sample between two screen frames.
    const all = e.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const ev of all.length ? all : [e.nativeEvent]) {
      const pt = inkPoint(ev, a.stroke.pen);
      if (a.snapped) a.stroke.points = [a.stroke.points[0], pt];
      else a.stroke.points.push(pt);
    }
    schedule();
  };

  const onUp = (e: React.PointerEvent) => {
    const cancelled = e.type === "pointercancel";
    if (e.pointerType === "touch") {
      touches.current.delete(e.pointerId);
      const g = gesture.current;
      if (g && touches.current.size === 0) {
        gesture.current = null;
        // Two fingers tapped: undo. Three: redo.
        if (!g.moved && !cancelled && performance.now() - g.at < 350) step(g.fingers === 2);
        else { bake(); sync(); }
        return;
      }
    }
    if (active.current?.id !== e.pointerId) return;
    if (cancelled && e.pointerType === "touch") cancelStroke();
    else finishStroke();
  };

  const clear = () => {
    if (!ui.clear) return;
    ops.current = [...ops.current, { tool: "clear" }];
    redone.current = [];
    haptics.tap();
    bake();
    keep();
    sync();
  };

  const save = () => {
    const p = page.current;
    if (!p || !canSave(ops.current)) return;
    const k = exportScale(p);
    const layer = () => {
      const c = document.createElement("canvas");
      c.width = Math.round(p.w * k); c.height = Math.round(p.h * k);
      return c;
    };
    const ink = layer(), out = layer();
    const ictx = ink.getContext("2d")!;
    ictx.scale(k, k);
    for (const s of visibleStrokes(ops.current)) paint(ictx, s, true);
    const octx = out.getContext("2d")!;
    octx.fillStyle = PAPER;
    octx.fillRect(0, 0, out.width, out.height);
    octx.drawImage(ink, 0, 0);
    out.toBlob((blob) => {
      if (!blob) return;
      ops.current = [];
      redone.current = [];
      keep();
      onSave(blob);
    }, "image/png");
  };

  if (!open) return null;

  const key = "tt-key w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0 transition-transform active:scale-90 disabled:opacity-30";
  const keyStyle = { backgroundColor: "var(--card)", border: "1px solid var(--border)", color: "var(--foreground)" };
  const chosen = { backgroundColor: "var(--foreground)", border: "1px solid var(--foreground)", color: "var(--background)" };
  const tools = [["pen", "Pen", PenTool], ["marker", "Highlighter", Highlighter], ["eraser", "Eraser", Eraser]] as const;

  return (
    <div
      role="dialog"
      aria-label="Sketch"
      className="fixed inset-0 z-[100] flex flex-col select-none overflow-hidden"
      style={{ backgroundColor: "var(--background)", height: "100dvh", WebkitUserSelect: "none", WebkitTouchCallout: "none" }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        className="flex items-center gap-2 px-3 flex-shrink-0"
        style={{ borderBottom: "1px solid var(--border)", paddingTop: "calc(env(safe-area-inset-top) + 8px)", paddingBottom: 8 }}
      >
        <button onClick={onClose} aria-label="Close sketch" className={key} style={keyStyle}><X size={18} /></button>
        <button onClick={() => step(true)} disabled={!ui.undo} aria-label="Undo" title="Undo (two-finger tap)" className={key} style={keyStyle}><Undo2 size={18} /></button>
        <button onClick={() => step(false)} disabled={!ui.redo} aria-label="Redo" title="Redo (three-finger tap)" className={key} style={keyStyle}><Redo2 size={18} /></button>
        <div className="flex-1" />
        {ui.zoomed && (
          <button onClick={refit} aria-label="Fit page" className={key} style={keyStyle}><Maximize2 size={18} /></button>
        )}
        <button onClick={clear} disabled={!ui.clear} aria-label="Clear page" className={key} style={keyStyle}><Trash2 size={18} /></button>
        <button
          onClick={save}
          disabled={!ui.save}
          className="h-11 px-5 rounded-xl text-sm font-semibold flex-shrink-0 transition-transform active:scale-95 disabled:opacity-30"
          style={{ backgroundColor: "var(--foreground)", color: "var(--background)" }}
        >
          Done
        </button>
      </div>

      <div
        ref={stageRef}
        data-stage
        className="relative flex-1 overflow-hidden"
        style={{ minHeight: 0, touchAction: "none", backgroundColor: "#050505", cursor: "crosshair" }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      >
        <div ref={paperRef} className="absolute left-0 top-0 pointer-events-none" style={{ backgroundColor: PAPER, boxShadow: "0 0 0 1px rgba(255,255,255,0.08)" }} />
        <canvas ref={inkRef} aria-label="Drawing" className="absolute left-0 top-0 pointer-events-none" style={{ transformOrigin: "0 0" }} />
        <canvas ref={liveRef} className="absolute left-0 top-0 pointer-events-none" style={{ transformOrigin: "0 0" }} />
      </div>

      <div
        className="flex-shrink-0 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 px-3 pt-2"
        style={{ borderTop: "1px solid var(--border)", paddingBottom: "max(12px, env(safe-area-inset-bottom))" }}
      >
        <div className="flex gap-2">
          {tools.map(([id, label, Icon]) => (
            <button key={id} onClick={() => { setTool(id); haptics.tap(); }} aria-label={label} aria-pressed={tool === id}
              className={key} style={tool === id ? chosen : keyStyle}>
              <Icon size={18} />
            </button>
          ))}
          <button onClick={() => { choosePenOnly(!penOnly); haptics.tap(); }} aria-label="Draw with finger" aria-pressed={!penOnly}
            title={penOnly ? "Only the Pencil draws" : "Fingers can draw"} className={key} style={penOnly ? keyStyle : chosen}>
            <Hand size={18} />
          </button>
        </div>
        <div className="flex">
          {SIZES.map((s, i) => (
            <button key={s} onClick={() => setSize(s)} aria-label={`Size ${i + 1}`} aria-pressed={size === s}
              className="w-10 h-11 flex items-center justify-center">
              <span className="rounded-full" style={{ width: 5 + i * 5, height: 5 + i * 5, backgroundColor: size === s ? "var(--foreground)" : "var(--muted-foreground)", opacity: size === s ? 1 : 0.45 }} />
            </button>
          ))}
        </div>
        <div className="flex">
          {COLORS.map((c) => (
            <button key={c} onClick={() => { setColor(c); if (tool === "eraser") setTool("pen"); }} aria-label={`Colour ${c}`} aria-pressed={color === c}
              className="w-[42px] h-11 flex items-center justify-center">
              <span className="w-7 h-7 rounded-full transition-transform" style={{
                backgroundColor: c,
                boxShadow: color === c && tool !== "eraser" ? "0 0 0 2px var(--background), 0 0 0 4px var(--foreground)" : "inset 0 0 0 1px rgba(127,127,127,0.5)",
                transform: color === c && tool !== "eraser" ? "scale(1.05)" : "none",
              }} />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
