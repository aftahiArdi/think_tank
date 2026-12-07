// Motion and shape of the cursor smear. Pure, so verify/test-smear.ts can check it.
//
// Each corner of the caret is a critically damped spring pulled to its new spot.
// Unlike easing a fixed fraction per frame, a spring starts and stops softly,
// keeps its speed when the target moves again mid-flight (fast typing stays one
// continuous glide), never wobbles from rest, and, solved exactly, looks the same
// at 60 and 120 Hz.

export type Pt = [number, number];
export interface Corner { x: number; y: number; vx: number; vy: number }

/** Spring speeds per second: corners facing the move are quick, the tail lags. */
export const HEAD = 60;
export const TAIL = 28;
/** The longest the tail may trail behind, so a jump across the box isn't a long beam. */
export const MAX_TRAIL = 140;

export const rest = (target: Pt[]): Corner[] => target.map(([x, y]) => ({ x, y, vx: 0, vy: 0 }));

function spring(pos: number, vel: number, to: number, w: number, t: number): [number, number] {
  const d = pos - to;
  const b = vel + w * d;
  const decay = Math.exp(-w * t);
  return [to + (d + b * t) * decay, (vel - w * b * t) * decay];
}

const centre = (pts: { x: number; y: number }[]): Pt => [
  pts.reduce((s, p) => s + p.x, 0) / pts.length,
  pts.reduce((s, p) => s + p.y, 0) / pts.length,
];

/** Per-theme spring speeds and trail cap; anything left out keeps the default. */
export interface Tune { head?: number; tail?: number; maxTrail?: number }

/** Advance the corners by `ms`. Returns true once they have landed. */
export function step(corners: Corner[], target: Pt[], ms: number, tune: Tune = {}): boolean {
  const head = tune.head ?? HEAD, tail = tune.tail ?? TAIL, maxTrail = tune.maxTrail ?? MAX_TRAIL;
  const t = ms / 1000;
  const goal = centre(target.map(([x, y]) => ({ x, y })));
  const from = centre(corners);
  const dx = goal[0] - from[0], dy = goal[1] - from[1], len = Math.hypot(dx, dy) || 1;
  // How far each corner leads in the direction of travel, -1 (trailing) to 1 (leading).
  const lead = target.map(([x, y]) => ((x - goal[0]) * dx + (y - goal[1]) * dy) / len);
  const span = Math.max(...lead.map(Math.abs)) || 1;
  let landed = true;
  corners.forEach((c, i) => {
    const w = tail + ((head - tail) * (lead[i] / span + 1)) / 2;
    const [tx, ty] = target[i];
    [c.x, c.vx] = spring(c.x, c.vx, tx, w, t);
    [c.y, c.vy] = spring(c.y, c.vy, ty, w, t);
    if (Math.hypot(c.x - tx, c.y - ty) > 0.4 || Math.hypot(c.vx, c.vy) > 12) landed = false;
  });
  // Cap the stretch, measured from the corner that is furthest along. (Capping
  // each corner's own distance would squash a long jump into a short block.)
  const left = corners.map((c, i) => Math.hypot(c.x - target[i][0], c.y - target[i][1]));
  const limit = Math.min(...left) + maxTrail;
  corners.forEach((c, i) => {
    if (left[i] <= limit) return;
    const k = limit / left[i];
    c.x = target[i][0] + (c.x - target[i][0]) * k;
    c.y = target[i][1] + (c.y - target[i][1]) * k;
  });
  return landed;
}

/** Convex outline of some points. Corners moving at different speeds can cross
 *  over; filling them in a fixed order would then pinch into a bow tie. */
export function hull(points: Pt[]): Pt[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const turn = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: Pt[]) => {
    const out: Pt[] = [];
    for (const q of list) {
      while (out.length > 1 && turn(out[out.length - 2], out[out.length - 1], q) <= 0) out.pop();
      out.push(q);
    }
    out.pop();
    return out;
  };
  return [...half(p), ...half([...p].reverse())];
}
