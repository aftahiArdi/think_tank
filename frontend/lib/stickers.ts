/** Stickers on notes. Positions are in note widths: x 0..1 across, y downwards
 *  from the top of the text, size the sticker's width, rotation in degrees. */
export interface Sticker { id: number; url: string; width: number; height: number }
export interface Position { sticker_id: number; x: number; y: number; size: number; rotation: number }
export interface Placed extends Position { key: string; url: string; width: number; height: number }
export interface Point { x: number; y: number }

export const MIN_SIZE = 0.08;
export const MIN_Y = -3;
export const MAX_ON_NOTE = 40;

const between = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

export function clampPlaced(p: Placed, maxY: number): Placed {
  return { ...p, x: between(p.x, 0, 1), y: between(p.y, MIN_Y, maxY), size: between(p.size, MIN_SIZE, 1),
    rotation: ((p.rotation % 360) + 360) % 360 };
}

let made = 0;
export const newKey = () => `s${Date.now().toString(36)}-${made++}`;

export function newPlaced(s: Sticker, x: number, y: number, random: () => number = Math.random): Placed {
  return { key: newKey(), sticker_id: s.id, url: s.url, width: s.width, height: s.height,
    x, y, size: 0.28, rotation: (Math.round(random() * 24 - 12) + 360) % 360 };
}

const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
const angle = (a: Point, b: Point) => (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;

function transformed(p: Placed, from: [Point, Point], to: [Point, Point]): Placed {
  const before = distance(...from);
  if (before < 1) return p;
  return { ...p, size: p.size * (distance(...to) / before), rotation: p.rotation + angle(...to) - angle(...from) };
}

/** The corner handle: stretch and turn around the sticker's middle. */
export const handleDrag = (start: Placed, middle: Point, from: Point, to: Point): Placed =>
  transformed(start, [middle, from], [middle, to]);

/** Two fingers, in pixels, on a note `width` pixels wide. */
export function pinch(start: Placed, from: [Point, Point], to: [Point, Point], width: number): Placed {
  const mid = ([a, b]: [Point, Point]) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const [a, b] = [mid(from), mid(to)];
  const next = transformed(start, from, to);
  return { ...next, x: start.x + (b.x - a.x) / width, y: start.y + (b.y - a.y) / width };
}

export const toSave = (list: Placed[]): Position[] =>
  list.map(({ sticker_id, x, y, size, rotation }) => ({ sticker_id, x, y, size, rotation }));
