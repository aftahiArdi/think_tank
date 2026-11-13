import type { Idea } from "@/lib/types";

export function formatDate(timestamp: string): string {
  const date = new Date(timestamp.replace(" ", "T"));
  return date.toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

export function formatTime(timestamp: string): string {
  const date = new Date(timestamp.replace(" ", "T"));
  return date.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
}

export function groupByDate(ideas: Idea[]): Map<string, Idea[]> {
  const groups = new Map<string, Idea[]>();
  for (const idea of ideas) {
    const dateKey = idea.timestamp.split(" ")[0]; // "YYYY-MM-DD"
    const existing = groups.get(dateKey) || [];
    existing.push(idea);
    groups.set(dateKey, existing);
  }
  return groups;
}

// Server timestamps are naive "YYYY-MM-DD HH:MM:SS" strings in Vancouver time.
// Compare against the same clock, not the browser's UTC (toISOString) or local zone.
const TZ = "America/Vancouver";

/** "YYYY-MM-DD HH:MM:SS" for right now, in the server's timezone. */
export function nowTimestamp(): string {
  return new Date().toLocaleString("sv-SE", { timeZone: TZ, hour12: false });
}

/** "YYYY-MM-DD" for today, in the server's timezone. */
export function todayKey(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: TZ });
}
