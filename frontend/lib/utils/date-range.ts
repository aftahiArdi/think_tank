import type { DateRange } from "@/lib/api";

/**
 * Pure date helpers for the feed's range picker.
 *
 * Everything here works on `YYYY-MM-DD` strings in *local* time. The app is
 * Vancouver-only and the backend compares these against local timestamp strings,
 * so going through UTC would shift days across the date line. `toKey` therefore
 * reads the local components rather than using `toISOString()`.
 */

export type DayKey = string; // YYYY-MM-DD

export function toKey(d: Date): DayKey {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function fromKey(key: DayKey): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function todayKey(): DayKey {
  return toKey(new Date());
}

export function addDays(key: DayKey, delta: number): DayKey {
  const d = fromKey(key);
  d.setDate(d.getDate() + delta);
  return toKey(d);
}

/** Inclusive day count between two keys. Same day → 1. */
export function daysBetween(from: DayKey, to: DayKey): number {
  const ms = fromKey(to).getTime() - fromKey(from).getTime();
  return Math.round(ms / 86_400_000) + 1;
}

/** Orders a pair so `from <= to`. The backend rejects reversed ranges. */
export function normalizeRange(a: DayKey, b: DayKey): DateRange {
  return a <= b ? { from: a, to: b } : { from: b, to: a };
}

// --- presets ---------------------------------------------------------------

/** Last N days *including today* — "Last 7 days" spans today and the 6 before it. */
export function lastNDays(n: number, today: DayKey = todayKey()): DateRange {
  return { from: addDays(today, -(n - 1)), to: today };
}

export function thisMonth(today: DayKey = todayKey()): DateRange {
  const d = fromKey(today);
  return { from: toKey(new Date(d.getFullYear(), d.getMonth(), 1)), to: today };
}

export const PRESETS: { label: string; build: (today?: DayKey) => DateRange }[] = [
  { label: "Last 7 days", build: (t) => lastNDays(7, t) },
  { label: "Last 30 days", build: (t) => lastNDays(30, t) },
  { label: "This month", build: (t) => thisMonth(t) },
];

// --- month grid ------------------------------------------------------------

export interface MonthCell {
  key: DayKey;
  day: number;
  inMonth: boolean;
}

/**
 * A 6-row × 7-column grid for the given month, padded with the leading/trailing
 * days of the adjacent months so every row is full. Weeks start on Sunday.
 */
export function monthGrid(year: number, month: number): MonthCell[] {
  const first = new Date(year, month, 1);
  const start = new Date(year, month, 1 - first.getDay());
  const cells: MonthCell[] = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    cells.push({ key: toKey(d), day: d.getDate(), inMonth: d.getMonth() === month });
  }
  return cells;
}

export function isWithin(key: DayKey, range: DateRange | null): boolean {
  if (!range) return false;
  return key >= range.from && key <= range.to;
}

// --- density ---------------------------------------------------------------

export type Density = 0 | 1 | 2 | 3;

/** Buckets a day's idea count into a dot intensity. Avg is ~8/day, max ~60. */
export function densityOf(count: number | undefined): Density {
  if (!count) return 0;
  if (count <= 3) return 1;
  if (count <= 9) return 2;
  return 3;
}

/** Total ideas inside a range, summed from the already-loaded day-count map. */
export function countWithin(counts: Record<string, number>, range: DateRange | null): number {
  if (!range) return 0;
  let total = 0;
  for (const [key, n] of Object.entries(counts)) {
    if (key >= range.from && key <= range.to) total += n;
  }
  return total;
}

// --- formatting ------------------------------------------------------------

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const MONTHS_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** "Mar 4 – 11", "Mar 28 – Apr 2", "Mar 4" for a single day. */
export function formatRange(range: DateRange): string {
  const a = fromKey(range.from);
  const b = fromKey(range.to);
  const left = `${MONTHS_SHORT[a.getMonth()]} ${a.getDate()}`;
  if (range.from === range.to) return left;
  const right =
    a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear()
      ? `${b.getDate()}`
      : `${MONTHS_SHORT[b.getMonth()]} ${b.getDate()}`;
  return `${left} – ${right}`;
}
