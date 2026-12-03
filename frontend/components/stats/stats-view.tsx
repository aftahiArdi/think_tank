"use client";

// Stats are computed server-side (GET /stats/overview, ~7 KB) — this screen
// used to download the full text of every note (~370 KB) and crunch it here.

import { useState } from "react";
import useSWR from "swr";
import { BookOpen, Flame, Sparkles, Play, Check } from "lucide-react";
import type { Idea } from "@/lib/types";
import { fetchCapsules, fetchStatsOverview, type StatsOverview } from "@/lib/api";
import { prettyDay } from "@/lib/capsule";
import { Lock } from "lucide-react";
import { WritingChart, MonthCalendar, MoodTrend, WhenYouWrite } from "./charts";
import { bookProgress, BOOKS } from "@/lib/books";
import { openReflect } from "@/lib/reflect-events";

interface StatsViewProps {
  // Kept for API compatibility with existing callers.
  ideas?: Idea[];
}

const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const DAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function formatHour(h: number): string {
  const start = h % 12 || 12;
  const end = (h + 1) % 12 || 12;
  return `${start}–${end} ${h < 12 ? "AM" : "PM"}`;
}

function parseDay(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function iso(d: Date): string {
  return d.toLocaleDateString("en-CA");
}

function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`rounded-xl p-4 ${className}`}
      style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}>
      {children}
    </div>
  );
}

function StatCard({ label, value, sub, accent }: { label: string; value: string | number; sub?: string; accent?: boolean }) {
  return (
    <div className="rounded-xl p-3 text-center"
      style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}>
      <p className="text-xl font-bold tabular-nums leading-none"
        style={{ color: accent ? "var(--primary)" : "var(--foreground)" }}>
        {value}
      </p>
      {sub && <p className="text-[9px] mt-1 leading-tight" style={{ color: "var(--muted-foreground)" }}>{sub}</p>}
      <p className="text-[9px] mt-0.5 uppercase tracking-wider leading-tight" style={{ color: "var(--muted-foreground)" }}>
        {label}
      </p>
    </div>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-[11px] uppercase tracking-wider mb-2.5" style={{ color: "var(--muted-foreground)" }}>
      {children}
    </p>
  );
}

// ---------------------------------------------------------------- milestones

function Milestones({ words }: { words: number }) {
  const p = bookProgress(words);
  const [showAll, setShowAll] = useState(false);
  return (
    <Card>
      <div className="flex items-baseline justify-between">
        <p className="text-3xl font-black tabular-nums tracking-tight" style={{ color: "var(--foreground)" }}>
          {words.toLocaleString()}
        </p>
        <p className="text-[11px]" style={{ color: "var(--muted-foreground)" }}>words written</p>
      </div>

      {p.next ? (
        <>
          <div className="mt-3 h-2.5 rounded-full overflow-hidden" style={{ backgroundColor: "var(--muted)" }}>
            <div className="h-full rounded-full transition-[width] duration-700"
              style={{
                width: `${Math.max(2, p.ofNext * 100)}%`,
                background: "linear-gradient(90deg, color-mix(in oklab, var(--primary) 55%, transparent), var(--primary))",
              }} />
          </div>
          <p className="text-xs mt-2 leading-snug" style={{ color: "var(--muted-foreground)" }}>
            <span style={{ color: "var(--foreground)", fontWeight: 600 }}>{Math.floor(p.ofNext * 100)}%</span> of{" "}
            <em>{p.next.title}</em> · {p.remaining.toLocaleString()} words to go
          </p>
        </>
      ) : (
        <p className="text-xs mt-2" style={{ color: "var(--primary)" }}>You&apos;ve out-written War and Peace. Legend.</p>
      )}

      {p.passed.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mt-3">
          {p.passed.slice(-3).map((b) => (
            <span key={b.title} className="flex items-center gap-1 text-[10.5px] px-2 py-1 rounded-full"
              style={{ backgroundColor: "color-mix(in oklab, var(--primary) 14%, transparent)", color: "var(--foreground)" }}>
              <BookOpen size={10} /> {b.title} <Check size={10} strokeWidth={3} />
            </span>
          ))}
        </div>
      )}

      <button onClick={() => setShowAll((v) => !v)} className="tap text-[10.5px] mt-3"
        style={{ color: "var(--muted-foreground)" }}>
        {showAll ? "Hide" : "See"} the whole shelf
      </button>
      {showAll && (
        <div className="mt-2 space-y-1.5">
          {BOOKS.map((b) => {
            const done = b.words <= words;
            return (
              <div key={b.title} className="flex items-center gap-2 text-[11px]">
                <span className="w-4 flex justify-center">{done && <Check size={12} strokeWidth={3} />}</span>
                <span className="flex-1 truncate" style={{ color: done ? "var(--foreground)" : "var(--muted-foreground)" }}>
                  {b.title} <span style={{ opacity: 0.6 }}>· {b.author}</span>
                </span>
                <span className="tabular-nums" style={{ color: "var(--muted-foreground)" }}>≈{(b.words / 1000).toFixed(0)}k</span>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- weekly streak

function WeeklyStreak({ s }: { s: StatsOverview }) {
  const w = s.weekly;
  const start = parseDay(w.week_start);
  const done = new Set(w.this_week_days);
  const need = Math.max(0, w.goal - done.size);
  return (
    <Card>
      <div className="flex items-start justify-between">
        <div>
          <p className="flex items-center gap-1.5 text-2xl font-bold tabular-nums" style={{ color: "var(--foreground)" }}>
            <Flame size={20} style={{ color: w.streak > 0 ? "#fb923c" : "var(--muted-foreground)" }} />
            {w.streak} week{w.streak === 1 ? "" : "s"}
          </p>
          <p className="text-[11px] mt-0.5" style={{ color: "var(--muted-foreground)" }}>
            weekly streak · write on {w.goal}+ days a week
          </p>
        </div>
        <div className="text-right">
          <p className="text-sm font-semibold tabular-nums" style={{ color: "var(--foreground)" }}>{w.longest}</p>
          <p className="text-[10px]" style={{ color: "var(--muted-foreground)" }}>best</p>
        </div>
      </div>

      <div className="flex justify-between mt-4">
        {DAY_SHORT.map((label, i) => {
          const d = new Date(start);
          d.setDate(start.getDate() + i);
          const key = iso(d);
          const isToday = key === s.today;
          const hit = done.has(key);
          const future = key > s.today;
          return (
            <div key={label} className="flex flex-col items-center gap-1.5">
              <div className="w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-semibold transition-colors"
                style={{
                  backgroundColor: hit ? "var(--primary)" : "transparent",
                  color: hit ? "var(--primary-foreground)" : "var(--muted-foreground)",
                  border: hit ? "none" : `1.5px ${future ? "dashed" : "solid"} ${isToday ? "var(--primary)" : "var(--border)"}`,
                  opacity: future ? 0.5 : 1,
                }}>
                {hit ? <Check size={14} strokeWidth={3} /> : d.getDate()}
              </div>
              <span className="text-[9px]" style={{ color: isToday ? "var(--foreground)" : "var(--muted-foreground)" }}>{label[0]}</span>
            </div>
          );
        })}
      </div>

      <p className="text-xs mt-3" style={{ color: need === 0 ? "var(--primary)" : "var(--muted-foreground)" }}>
        {need === 0
          ? `This week counts. ${w.streak > 1 ? `${w.streak} in a row.` : "Keep it going next week."}`
          : `${need} more day${need === 1 ? "" : "s"} this week to ${w.streak > 0 ? "keep the streak" : "start a streak"}.`}
      </p>
      <p className="text-[10px] mt-1" style={{ color: "var(--muted-foreground)", opacity: 0.7 }}>
        {w.good_weeks} of {w.total_weeks} weeks hit the goal · daily streak {s.streak} (best {s.longest_streak})
      </p>
    </Card>
  );
}

const TYPE_CONFIG = [
  { key: "text", label: "Text", color: "#4ade80" },
  { key: "image", label: "Photo", color: "#60a5fa" },
  { key: "sketch", label: "Sketch", color: "#a78bfa" },
  { key: "video", label: "Video", color: "#fb923c" },
  { key: "audio", label: "Voice", color: "#f472b6" },
  { key: "mixed", label: "Mixed", color: "#facc15" },
];

export function StatsView(_props: StatsViewProps) {
  const { data: s, isLoading } = useSWR("stats-overview", () => fetchStatsOverview(), {
    revalidateOnFocus: false,
  });
  const { data: caps } = useSWR("capsules", fetchCapsules);

  if (isLoading && !s) {
    return <div className="pt-16 text-center text-sm" style={{ color: "var(--muted-foreground)" }}>Loading stats…</div>;
  }
  if (!s || s.empty) {
    return (
      <div className="pt-16 text-center" style={{ color: "var(--muted-foreground)" }}>
        <p className="text-sm">No ideas yet.</p>
        <p className="text-xs mt-1">Tap + to capture your first one.</p>
      </div>
    );
  }

  const weekDiff = s.this_week - s.last_week;
  const peakHour = s.hours.indexOf(Math.max(...s.hours));
  const bestDow = s.dow.indexOf(Math.max(...s.dow));
  const since = parseDay(s.since).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  const [bmY, bmM] = s.best_month.month.split("-").map(Number);
  const types = TYPE_CONFIG.map((t) => ({ ...t, count: s.types[t.key] || 0 }))
    .filter((t) => t.count > 0)
    .map((t) => ({ ...t, pct: Math.round((t.count / s.total) * 100) }));
  const lastMonth = new Date(parseDay(s.today).getFullYear(), parseDay(s.today).getMonth() - 1, 1);
  const wrapLabel = parseDay(s.today).getDate() <= 7
    ? lastMonth.toLocaleDateString("en-US", { month: "long" })
    : parseDay(s.today).toLocaleDateString("en-US", { month: "long" }) + " so far";

  return (
    <div className="space-y-6 pt-2 pb-4 min-w-0">
      <WeeklyStreak s={s} />

      {/* Hero: words and the book shelf */}
      <div>
        <SectionLabel>Your book</SectionLabel>
        <Milestones words={s.total_words} />
      </div>

      {/* Wrapped + Rewind */}
      <div className="grid grid-cols-2 gap-2">
        <button onClick={() => openReflect({ type: "wrapped" })}
          className="rounded-xl p-3 text-left active:scale-[0.98] transition-transform"
          style={{ background: "linear-gradient(135deg, color-mix(in oklab, var(--primary) 30%, var(--card)), var(--card))", border: "1px solid var(--border)" }}>
          <Sparkles size={16} style={{ color: "var(--primary)" }} />
          <p className="text-sm font-semibold mt-2" style={{ color: "var(--foreground)" }}>Wrapped</p>
          <p className="text-[10px]" style={{ color: "var(--muted-foreground)" }}>{wrapLabel}</p>
        </button>
        <button onClick={() => openReflect({ type: "rewind" })}
          className="rounded-xl p-3 text-left active:scale-[0.98] transition-transform"
          style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}>
          <Play size={16} style={{ color: "var(--primary)" }} />
          <p className="text-sm font-semibold mt-2" style={{ color: "var(--foreground)" }}>Rewind</p>
          <p className="text-[10px]" style={{ color: "var(--muted-foreground)" }}>
            {s.replies > 0 ? `${s.replies} ${s.replies === 1 ? "reply" : "replies"} to past you` : "scroll your past"}
          </p>
        </button>
      </div>

      <div className="rounded-xl p-3 flex items-center gap-3"
        style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}>
        <Lock size={16} style={{ color: "var(--primary)" }} />
        {caps && caps.sealed.length > 0 ? (
          <p className="text-xs" style={{ color: "var(--muted-foreground)" }}>
            <span className="font-semibold" style={{ color: "var(--foreground)" }}>
              {caps.sealed.length} time capsule{caps.sealed.length === 1 ? "" : "s"} sealed
            </span>
            {" "}· next opens {prettyDay(caps.sealed[0].unlock_on)}
          </p>
        ) : (
          <p className="text-xs" style={{ color: "var(--muted-foreground)" }}>
            Write to future you: tap <span style={{ color: "var(--foreground)" }}>Capsule</span> when writing a note to seal it for 1–12 months.
          </p>
        )}
      </div>

      <div className="grid grid-cols-3 gap-2">
        <StatCard label="ideas" value={s.total.toLocaleString()} sub={`since ${since}`} />
        <StatCard label="avg / day" value={s.avg_per_day} />
        <StatCard label="active days" value={s.active_days} accent />
      </div>

      <div>
        <SectionLabel>Writing</SectionLabel>
        <WritingChart s={s} />
      </div>

      <div>
        <SectionLabel>Calendar</SectionLabel>
        <MonthCalendar s={s} />
      </div>

      <div>
        <SectionLabel>Mood</SectionLabel>
        <MoodTrend />
      </div>

      <div>
        <SectionLabel>This week vs last</SectionLabel>
        <Card>
          <div className="flex items-end justify-between">
            <div>
              <p className="text-3xl font-bold tabular-nums" style={{ color: "var(--foreground)" }}>{s.this_week}</p>
              <p className="text-[10px] mt-0.5" style={{ color: "var(--muted-foreground)" }}>this week</p>
            </div>
            <div className="px-3 py-1 rounded-full text-xs font-semibold"
              style={{
                backgroundColor: weekDiff >= 0 ? "color-mix(in oklab, var(--primary) 14%, transparent)" : "var(--muted)",
                color: weekDiff >= 0 ? "var(--primary)" : "var(--muted-foreground)",
              }}>
              {weekDiff >= 0 ? "+" : ""}{weekDiff} vs last week
            </div>
            <div className="text-right">
              <p className="text-3xl font-bold tabular-nums" style={{ color: "var(--muted-foreground)", opacity: 0.4 }}>{s.last_week}</p>
              <p className="text-[10px] mt-0.5" style={{ color: "var(--muted-foreground)" }}>last week</p>
            </div>
          </div>
        </Card>
      </div>

      {s.bursts.count > 0 && (
        <div>
          <SectionLabel>Burst sessions</SectionLabel>
          <Card>
            <p className="text-3xl font-bold tabular-nums" style={{ color: "var(--foreground)" }}>{s.bursts.count}</p>
            <p className="text-xs mt-1" style={{ color: "var(--muted-foreground)" }}>times you captured 3+ ideas in 30 min</p>
            <div className="flex gap-4 mt-3">
              <div>
                <p className="text-sm font-semibold tabular-nums" style={{ color: "var(--foreground)" }}>{s.bursts.avg}</p>
                <p className="text-[10px]" style={{ color: "var(--muted-foreground)" }}>avg per burst</p>
              </div>
              <div>
                <p className="text-sm font-semibold tabular-nums" style={{ color: "var(--foreground)" }}>{s.bursts.max}</p>
                <p className="text-[10px]" style={{ color: "var(--muted-foreground)" }}>record burst</p>
              </div>
            </div>
          </Card>
        </div>
      )}

      <div>
        <SectionLabel>When you write</SectionLabel>
        <WhenYouWrite s={s} />
      </div>

      <div>
        <SectionLabel>By type</SectionLabel>
        <Card className="space-y-3">
          {types.map((t) => (
            <div key={t.key}>
              <div className="flex justify-between mb-1">
                <span className="text-xs" style={{ color: "var(--muted-foreground)" }}>{t.label}</span>
                <span className="text-xs font-medium" style={{ color: "var(--foreground)" }}>{t.count.toLocaleString()} · {t.pct}%</span>
              </div>
              <div className="h-1 rounded-full" style={{ backgroundColor: "var(--muted)" }}>
                <div className="h-full rounded-full" style={{ width: `${t.pct}%`, backgroundColor: t.color }} />
              </div>
            </div>
          ))}
        </Card>
      </div>

      <div>
        <SectionLabel>Patterns</SectionLabel>
        <div className="grid grid-cols-2 gap-2">
          {[
            ["Most active day", DAY_NAMES[bestDow], null],
            ["Peak hour", formatHour(peakHour), null],
            ["Best month", new Date(bmY, bmM - 1).toLocaleDateString("en-US", { month: "long" }), `${s.best_month.count} ideas · ${bmY}`],
            ["Prompts answered", String(s.prompts_answered), null],
          ].map(([label, value, sub]) => (
            <Card key={label as string} className="p-3">
              <p className="text-[10px] mb-1" style={{ color: "var(--muted-foreground)" }}>{label}</p>
              <p className="text-sm font-semibold" style={{ color: "var(--foreground)" }}>{value}</p>
              {sub && <p className="text-[10px] mt-0.5" style={{ color: "var(--muted-foreground)" }}>{sub}</p>}
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}
