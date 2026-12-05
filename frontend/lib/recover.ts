// What to do when a page fails to load or render (usually a request that
// landed while the app was restarting). Pure, so verify/test-recover.ts can
// check that it retries on its own and can never loop.

const WINDOW_MS = 2 * 60 * 1000;
/** Waits before each automatic reload; together they outlast a restart. */
const DELAYS_MS = [0, 3000, 10000];

/** `saved` is the previous return's `save`. delayMs null = stop, show a button. */
export function planRecovery(saved: string | null, now: number): { delayMs: number | null; save: string } {
  let recent: number[] = [];
  try {
    const list = JSON.parse(saved ?? "[]");
    if (Array.isArray(list)) recent = list.filter((t) => typeof t === "number" && now - t < WINDOW_MS);
  } catch { /* start again */ }
  const delayMs = recent.length < DELAYS_MS.length ? DELAYS_MS[recent.length] : null;
  return { delayMs, save: JSON.stringify(delayMs === null ? recent : [...recent, now]) };
}
