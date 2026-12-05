/** The Retrofuture cat's temper: tricks when petted, gone when pestered. */
export type CatAct = "hop" | "love" | "wiggle" | "flip" | "squish" | "nap" | "flee";

const TRICKS: CatAct[] = ["hop", "love", "wiggle", "flip", "squish", "nap"];
export const TOO_MUCH = 7;          // presses...
export const PATIENCE_MS = 6000;    // ...within this long
export const AWAY_MS = 8000;        // from running off to being home again

export interface Cat { presses: number[]; next: number; backAt: number }

export const newCat = (): Cat => ({ presses: [], next: 0, backAt: 0 });

/** What the cat does about a press at `now` (ms). null: it isn't there. */
export function petCat(cat: Cat, now: number): { cat: Cat; act: CatAct | null } {
  if (now < cat.backAt) return { cat, act: null };
  const presses = [...cat.presses.filter((t) => now - t < PATIENCE_MS), now];
  if (presses.length >= TOO_MUCH) return { cat: { presses: [], next: cat.next, backAt: now + AWAY_MS }, act: "flee" };
  return { cat: { presses, next: cat.next + 1, backAt: cat.backAt }, act: TRICKS[cat.next % TRICKS.length] };
}
