// Time-capsule durations offered when sealing a note.
export const CAPSULE_OPTIONS = [
  { months: 1, label: "1 month" },
  { months: 3, label: "3 months" },
  { months: 6, label: "6 months" },
  { months: 12, label: "1 year" },
] as const;

/** Local date `months` from today as YYYY-MM-DD (clamped to the month's end). */
export function unlockDate(months: number, from = new Date()): string {
  const y = from.getFullYear(), m = from.getMonth() + months, d = from.getDate();
  const last = new Date(y, m + 1, 0).getDate();
  return new Date(y, m, Math.min(d, last)).toLocaleDateString("en-CA");
}

export function prettyDay(isoDay: string, withYear = true): string {
  const [y, m, d] = isoDay.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", {
    month: "short", day: "numeric", ...(withYear ? { year: "numeric" } : {}),
  });
}
