// The drawing maths behind the sketch pad, kept free of the DOM so it can be tested.

export type Tool = "pen" | "marker" | "eraser";
export interface Stroke {
  tool: Tool;
  color: string;
  size: number;
  /** Real pressure from a stylus; otherwise pressure is imitated from speed. */
  pen: boolean;
  points: number[][]; // [x, y, pressure] in page units
}
/** "clear" is an entry in the history, so clearing can be undone like any stroke. */
export type Op = Stroke | { tool: "clear" };
export interface Size { w: number; h: number }
export interface Point { x: number; y: number }
/** screen = page * scale + (x, y) */
export interface View { scale: number; x: number; y: number }
export interface Draft { page: Size; ops: Op[] }

export const MAX_ZOOM = 8;

export function visibleStrokes(ops: Op[]): Stroke[] {
  let from = 0;
  ops.forEach((o, i) => { if (o.tool === "clear") from = i + 1; });
  return ops.slice(from) as Stroke[];
}

export const canSave = (ops: Op[]) => visibleStrokes(ops).some((s) => s.tool !== "eraser");

export function fitView(page: Size, area: Size): View {
  const scale = Math.min(area.w / page.w, area.h / page.h);
  return { scale, x: (area.w - page.w * scale) / 2, y: (area.h - page.h * scale) / 2 };
}

export const toPage = (v: View, x: number, y: number): Point => ({ x: (x - v.x) / v.scale, y: (y - v.y) / v.scale });

const middle = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const apart = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** The view for two fingers that started at `from` and are now at `to`. */
export function pinchView(start: View, from: [Point, Point], to: [Point, Point], minZoom: number): View {
  const ratio = apart(...to) / Math.max(1, apart(...from));
  const scale = Math.min(MAX_ZOOM, Math.max(minZoom, start.scale * ratio));
  const anchor = toPage(start, middle(...from).x, middle(...from).y);
  const now = middle(...to);
  return { scale, x: now.x - anchor.x * scale, y: now.y - anchor.y * scale };
}

/** A roughly straight stroke becomes a ruler line; anything else is returned as is. */
export function straighten(points: number[][]): number[][] {
  if (points.length < 3) return points;
  const a = points[0], b = points[points.length - 1];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < 40) return points;
  let off = 0;
  for (const p of points) {
    off = Math.max(off, Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / len);
  }
  if (off > len * 0.08) return points;
  const pressure = points.reduce((n, p) => n + p[2], 0) / points.length;
  return [[a[0], a[1], pressure], [b[0], b[1], pressure]];
}

/** Twice the page size for sharpness, capped so iPad Safari can still allocate it. */
export const exportScale = (page: Size) => Math.min(2, 4096 / Math.max(page.w, page.h));

export function isDraft(d: unknown): d is Draft {
  const x = d as Draft | null;
  return !!x && x.page?.w > 0 && x.page?.h > 0 && Array.isArray(x.ops)
    && x.ops.every((o) => o?.tool === "clear" || (["pen", "marker", "eraser"].includes(o?.tool) && Array.isArray((o as Stroke).points)));
}
