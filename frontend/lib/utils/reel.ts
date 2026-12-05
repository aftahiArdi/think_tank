// Where a held drag on a full-screen reel should land. Pure, so
// verify/test-reel.ts can check it.

/** Drag this far, however slowly, and letting go moves on. */
export const COMMIT_PX = 45;
/** Or let go while moving at least this fast (px per ms). */
export const FLICK = 0.35;
/** Only movement this recent counts as the speed at release. */
const WINDOW_MS = 90;

export interface Sample { t: number; y: number }

export function releaseVelocity(samples: Sample[], now: number): number {
  const b = samples[samples.length - 1];
  if (!b || samples.length < 2 || now - b.t > WINDOW_MS) return 0; // held still
  const recent = samples.findIndex((s) => b.t - s.t <= WINDOW_MS);
  // At least two points, even when a busy phone spaces them widely.
  const a = samples[Math.min(recent, samples.length - 2)];
  return b.t > a.t && b.t - a.t <= 200 ? (b.y - a.y) / (b.t - a.t) : 0;
}

/** `dy` is how far the finger moved (down is positive, towards the one before). */
export function targetSlide(from: number, dy: number, velocity: number, count: number): number {
  let move = 0;
  if (Math.abs(velocity) >= FLICK) {
    // A flick back against the drag means "never mind".
    if (dy === 0 || Math.sign(velocity) === Math.sign(dy)) move = -Math.sign(velocity);
  } else if (Math.abs(dy) >= COMMIT_PX) {
    move = -Math.sign(dy);
  }
  return Math.max(0, Math.min(count - 1, from + move));
}
