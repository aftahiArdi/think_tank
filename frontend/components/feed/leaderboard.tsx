"use client";

import { Trophy } from "lucide-react";
import { IconBadge } from "@/components/ui/icon-badge";
import useSWR from "swr";
import { fetchLeaderboard } from "@/lib/api";
import { AvatarCircle } from "./avatar-circle";

const MEDALS = ["gold", "silver", "bronze"] as const;
const SHOWN = 10;

function weekLabel(start: string): string {
  return new Date(`${start}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** Who has written the most words since Monday. */
export function Leaderboard() {
  const { data } = useSWR("leaderboard", fetchLeaderboard);
  if (!data || data.entries.length === 0) return null;

  const most = Math.max(...data.entries.map((e) => e.words), 1);
  // The top ten, plus your own row if you're further down.
  const rows = data.entries.filter((e, i) => i < SHOWN || e.is_me);

  return (
    <section
      aria-label="Weekly leaderboard"
      className="rounded-2xl p-4 mb-2"
      style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
    >
      <div className="flex items-center justify-between mb-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold" style={{ color: "var(--foreground)" }}>
          <IconBadge icon={Trophy} tone="gold" size={24} /> Most words this week
        </h2>
        <p className="text-[11px]" style={{ color: "var(--muted-foreground)" }}>since Mon, {weekLabel(data.week_start)}</p>
      </div>
      <ol className="space-y-3">
        {rows.map((e) => (
          <li key={e.username} className="flex items-center gap-2.5">
            <span className="w-6 flex justify-center text-sm tabular-nums flex-shrink-0" style={{ color: "var(--muted-foreground)" }}>
              {e.words > 0 && e.rank <= MEDALS.length
                ? <IconBadge tone={MEDALS[e.rank - 1]} label={e.rank} size={22} />
                : e.words > 0 ? e.rank : "–"}
            </span>
            <AvatarCircle username={e.display_name || e.username} avatarUrl={e.avatar_url} size={30} />
            <div className="flex-1 min-w-0">
              <div className="flex items-baseline justify-between gap-2">
                <p className="text-sm truncate" style={{ color: "var(--foreground)", fontWeight: e.is_me ? 700 : 500 }}>
                  {e.display_name || e.username}{e.is_me && <span style={{ color: "var(--muted-foreground)", fontWeight: 400 }}> (you)</span>}
                </p>
                <p className="text-xs tabular-nums flex-shrink-0" style={{ color: "var(--muted-foreground)" }}>
                  {e.words.toLocaleString()} word{e.words === 1 ? "" : "s"}
                </p>
              </div>
              <div className="h-1.5 rounded-full mt-1 overflow-hidden" style={{ backgroundColor: "var(--muted)" }}>
                <div className="h-full rounded-full" style={{ width: `${(e.words / most) * 100}%`, backgroundColor: "var(--primary)" }} />
              </div>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
