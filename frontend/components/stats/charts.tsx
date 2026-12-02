"use client";

// Stats charts. Everything here reads like something you already know: bar
// charts with a range picker (Apple Health style: the header shows the total
// for the range and switches to the bar under your finger/mouse), a normal month
// calendar, and a mood line with W / M / 3M / 6M / Y / All.

import { useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { fetchMoods, type StatsOverview } from "@/lib/api";
import type { Mood } from "@/lib/types";
import { colorForValue, labelForValue } from "@/lib/mood";

// ---------------------------------------------------------------- helpers

export function parseDay(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}
export function iso(d: Date): string {
  return d.toLocaleDateString("en-CA");
}
function addDays(d: Date, n: number): Date {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}
function mondayOf(d: Date): Date {
  return addDays(d, -((d.getDay() + 6) % 7));
}
const fmt = (d: Date, o: Intl.DateTimeFormatOptions) => d.toLocaleDateString("en-US", o);
const daysBetween = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / 86400000);

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** Moods for the last `days` days (shares the `moods-N` SWR key with useMoods). */
function useMoodRange(days: number) {
  const n = Math.max(1, Math.min(3650, Math.ceil(days)));
  return useSWR(`moods-${n}`, () => fetchMoods(n)).data?.moods;
}

const muted = "var(--muted-foreground)";
const fg = "var(--foreground)";

export function Segmented<T extends string>({ options, value, onChange }: {
  options: readonly T[]; value: T; onChange: (v: T) => void;
}) {
  return (
    <div className="flex rounded-lg p-0.5" style={{ backgroundColor: "var(--muted)" }}>
      {options.map((o) => (
        <button key={o} onClick={() => onChange(o)} aria-pressed={value === o}
          className="flex-1 px-2 py-1 rounded-md text-[11px] font-semibold"
          style={{
            backgroundColor: value === o ? "var(--background)" : "transparent",
            color: value === o ? fg : muted,
          }}>
          {o}
        </button>
      ))}
    </div>
  );
}

function ChartCard({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-xl p-4" style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}>
      {children}
    </div>
  );
}

/** The scrub header: big value + caption; swaps to the hovered bar's numbers. */
function Readout({ value, unit, caption, extra }: { value: string; unit?: string; caption: React.ReactNode; extra?: React.ReactNode }) {
  return (
    <div className="min-h-[52px] mb-2">
      <p className="text-[11px]" style={{ color: muted }}>{caption}</p>
      <p className="leading-tight">
        <span className="text-2xl font-bold tabular-nums" style={{ color: fg }}>{value}</span>
        {unit && <span className="text-xs ml-1" style={{ color: muted }}>{unit}</span>}
        {extra}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------- bar chart

/** Centre an axis label on its mark, but keep the first/last inside the chart. */
function tickPos(x: number, w: number, left = 0): { x: number; textAnchor: "start" | "middle" | "end" } {
  if (x - left < 16) return { x: left, textAnchor: "start" };
  if (w - x < 16) return { x: w, textAnchor: "end" };
  return { x, textAnchor: "middle" };
}

export type Bar = { key: string; value: number; tick?: string; caption: string; href?: string };

/** Single-series bars, rounded at the top, baseline-anchored, dashed average. */
function Bars({ bars, height = 150, avg, active, onActive, color = "var(--primary)" }: {
  bars: Bar[]; height?: number; avg?: number; active: number | null; onActive: (i: number | null) => void; color?: string;
}) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const max = Math.max(1, ...bars.map((b) => b.value), avg ?? 0);
  const TOP = 6, BOTTOM = 18;
  const ih = height - TOP - BOTTOM;
  const slot = w / Math.max(1, bars.length);
  const bw = Math.max(2, Math.min(28, slot - Math.max(2, slot * 0.28)));
  const r = Math.min(4, bw / 2);
  const y = (v: number) => TOP + ih - (v / max) * ih;

  const pick = (clientX: number) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box || !bars.length) return;
    const i = Math.floor((clientX - box.left) / slot);
    onActive(Math.max(0, Math.min(bars.length - 1, i)));
  };

  return (
    <div ref={ref} className="relative select-none" style={{ height, touchAction: "pan-y" }}
      onPointerMove={(e) => e.pointerType === "mouse" && pick(e.clientX)}
      onPointerDown={(e) => pick(e.clientX)}
      onPointerLeave={(e) => e.pointerType === "mouse" && onActive(null)}>
      {w > 0 && (
        <svg width={w} height={height} style={{ display: "block" }}>
          <line x1={0} x2={w} y1={TOP + ih + 0.5} y2={TOP + ih + 0.5} stroke="var(--border)" />
          {bars.map((b, i) => {
            if (b.value <= 0) return null;
            const x = i * slot + (slot - bw) / 2;
            const top = y(b.value);
            const h = TOP + ih - top;
            const rr = Math.min(r, h);
            const d = `M${x},${TOP + ih} V${top + rr} Q${x},${top} ${x + rr},${top} H${x + bw - rr} Q${x + bw},${top} ${x + bw},${top + rr} V${TOP + ih} Z`;
            return (
              <path key={b.key} d={d} fill={color}
                opacity={active == null || active === i ? 1 : 0.35}
                style={{ transition: "opacity 120ms" }} />
            );
          })}
          {avg != null && avg > 0 && (
            <>
              <line x1={0} x2={w} y1={y(avg)} y2={y(avg)} stroke={fg} strokeOpacity={0.35} strokeDasharray="3 3" />
              <text x={w - 2} y={y(avg) - 4} textAnchor="end" fontSize={9} fill={muted}>avg</text>
            </>
          )}
          {bars.map((b, i) => b.tick && (
            <text key={`t-${b.key}`} y={height - 4} fontSize={9} fill={muted} {...tickPos(i * slot + slot / 2, w)}>
              {b.tick}
            </text>
          ))}
          {active != null && bars[active] && (
            <rect x={active * slot} y={TOP} width={slot} height={ih} fill={fg} opacity={0.05} />
          )}
        </svg>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- writing

const RANGES = ["W", "M", "6M", "Y"] as const;
type Range = (typeof RANGES)[number];

function writingBars(s: StatsOverview, range: Range, metric: 0 | 1, offset = 0): { bars: Bar[]; days: number } {
  const today = parseDay(s.today);
  const val = (d: Date) => (s.days[iso(d)] ?? [0, 0])[metric];
  const bars: Bar[] = [];
  if (range === "W" || range === "M") {
    const n = range === "W" ? 7 : 30;
    const end = addDays(today, -n * offset);
    for (let i = n - 1; i >= 0; i--) {
      const d = addDays(end, -i);
      bars.push({
        key: iso(d),
        value: val(d),
        tick: range === "W" ? fmt(d, { weekday: "short" }) : (n - 1 - i) % 7 === 0 ? fmt(d, { month: "short", day: "numeric" }) : undefined,
        caption: fmt(d, { weekday: "long", month: "short", day: "numeric" }),
        href: `/recap/${iso(d)}`,
      });
    }
    return { bars, days: n };
  }
  if (range === "6M") {
    const lastMon = addDays(mondayOf(today), -7 * 26 * offset);
    let prevMonth = -1;
    for (let w = 25; w >= 0; w--) {
      const mon = addDays(lastMon, -7 * w);
      let v = 0;
      for (let k = 0; k < 7; k++) v += val(addDays(mon, k));
      const m = mon.getMonth();
      bars.push({
        key: iso(mon), value: v,
        tick: m !== prevMonth ? fmt(mon, { month: "short" }) : undefined,
        caption: `Week of ${fmt(mon, { month: "short", day: "numeric" })}`,
      });
      prevMonth = m;
    }
    return { bars, days: 26 * 7 };
  }
  // Y: 12 months
  for (let i = 11; i >= 0; i--) {
    const first = new Date(today.getFullYear(), today.getMonth() - i - 12 * offset, 1);
    const next = new Date(first.getFullYear(), first.getMonth() + 1, 1);
    let v = 0;
    for (let d = new Date(first); d < next; d = addDays(d, 1)) v += val(d);
    bars.push({
      key: iso(first), value: v,
      tick: fmt(first, { month: "narrow" }),
      caption: fmt(first, { month: "long", year: "numeric" }),
    });
  }
  return { bars, days: 365 };
}

export function WritingChart({ s }: { s: StatsOverview }) {
  const [range, setRange] = useState<Range>("M");
  const [metric, setMetric] = useState<0 | 1>(0);
  const [active, setActive] = useState<number | null>(null);

  const { bars, total, prev, perDay } = useMemo(() => {
    const cur = writingBars(s, range, metric);
    const before = writingBars(s, range, metric, 1);
    const total = cur.bars.reduce((a, b) => a + b.value, 0);
    const prev = before.bars.reduce((a, b) => a + b.value, 0);
    return { bars: cur.bars, total, prev, perDay: total / cur.days };
  }, [s, range, metric]);

  const unit = metric ? "words" : "ideas";
  const avgBar = bars.length ? total / bars.length : 0;
  const a = active != null ? bars[active] : null;
  const change = prev > 0 ? Math.round(((total - prev) / prev) * 100) : null;
  const span = { W: "this week", M: "last 30 days", "6M": "last 6 months", Y: "last 12 months" }[range];

  return (
    <ChartCard>
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="w-[180px]"><Segmented options={RANGES} value={range} onChange={(r) => { setRange(r); setActive(null); }} /></div>
        <div className="w-[110px]"><Segmented options={["Ideas", "Words"] as const} value={metric ? "Words" : "Ideas"} onChange={(m) => setMetric(m === "Words" ? 1 : 0)} /></div>
      </div>
      {a ? (
        <Readout value={a.value.toLocaleString()} unit={unit} caption={a.caption}
          extra={a.href && a.value > 0 && (
            <Link href={a.href} className="ml-3 text-xs font-semibold" style={{ color: "var(--primary)" }}>Open day →</Link>
          )} />
      ) : (
        <Readout value={total.toLocaleString()} unit={unit}
          caption={<>Total, {range === "W" ? "last 7 days" : span} · {perDay < 10 ? perDay.toFixed(1) : Math.round(perDay)} a day</>}
          extra={change != null && (
            <span className="ml-2 text-[11px] font-semibold" style={{ color: change >= 0 ? "var(--primary)" : muted }}>
              {change === 0 ? "same as previous" : `${change > 0 ? "▲" : "▼"} ${Math.abs(change)}% vs previous`}
            </span>
          )} />
      )}
      <Bars bars={bars} avg={avgBar} active={active} onActive={setActive} />
    </ChartCard>
  );
}

// ---------------------------------------------------------------- calendar

export function MonthCalendar({ s }: { s: StatsOverview }) {
  const today = parseDay(s.today);
  const [month, setMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
  const [picked, setPicked] = useState<string | null>(null);
  const first = parseDay(s.since);
  const canBack = month > new Date(first.getFullYear(), first.getMonth(), 1);
  const canFwd = month < new Date(today.getFullYear(), today.getMonth(), 1);

  const moods = useMoodRange(daysBetween(month, today) + 2);
  const moodByDay = useMemo(() => {
    const acc: Record<string, { sum: number; n: number; words: string[] }> = {};
    for (const m of moods ?? []) {
      const e = (acc[m.timestamp.slice(0, 10)] ??= { sum: 0, n: 0, words: [] });
      e.sum += m.mood_value;
      e.n++;
      if (m.label && !e.words.includes(m.label)) e.words.push(m.label);
    }
    return acc;
  }, [moods]);

  // Shade by this person's own quartiles so a giant day doesn't wash out the rest.
  const q = useMemo(() => {
    const v = Object.values(s.days).map((x) => x[0]).sort((a, b) => a - b);
    const at = (p: number) => v[Math.min(v.length - 1, Math.floor(p * v.length))] ?? 1;
    return [at(0.25), at(0.5), at(0.75)];
  }, [s.days]);
  const shade = (n: number) => (n <= q[0] ? 30 : n <= q[1] ? 50 : n <= q[2] ? 72 : 100);

  const cells: (Date | null)[] = [];
  const lead = (month.getDay() + 6) % 7;
  for (let i = 0; i < lead; i++) cells.push(null);
  const daysIn = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  for (let d = 1; d <= daysIn; d++) cells.push(new Date(month.getFullYear(), month.getMonth(), d));

  let written = 0, ideas = 0, elapsed = 0;
  for (let d = 1; d <= daysIn; d++) {
    const k = iso(new Date(month.getFullYear(), month.getMonth(), d));
    if (k > s.today) break;
    elapsed++;
    const v = s.days[k];
    if (v) { written++; ideas += v[0]; }
  }

  const pv = picked ? s.days[picked] ?? [0, 0] : null;
  const pm = picked ? moodByDay[picked] : undefined;
  const go = (n: number) => { setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1)); setPicked(null); };

  return (
    <ChartCard>
      <div className="flex items-center justify-between mb-1">
        <button onClick={() => go(-1)} disabled={!canBack} aria-label="Previous month"
          className="w-8 h-8 rounded-lg flex items-center justify-center disabled:opacity-25" style={{ color: muted }}>
          <ChevronLeft size={16} />
        </button>
        <div className="text-center">
          <p className="text-sm font-semibold" style={{ color: fg }}>{fmt(month, { month: "long", year: "numeric" })}</p>
          <p className="text-[11px]" style={{ color: muted }}>
            wrote on {written} of {elapsed} days · {ideas.toLocaleString()} ideas
          </p>
        </div>
        <button onClick={() => go(1)} disabled={!canFwd} aria-label="Next month"
          className="w-8 h-8 rounded-lg flex items-center justify-center disabled:opacity-25" style={{ color: muted }}>
          <ChevronRight size={16} />
        </button>
      </div>

      <div className="grid grid-cols-7 gap-y-1 mt-3">
        {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => (
          <p key={i} className="text-center text-[10px] font-semibold pb-1" style={{ color: muted }}>{d}</p>
        ))}
        {cells.map((d, i) => {
          if (!d) return <div key={`b${i}`} />;
          const k = iso(d);
          const v = s.days[k];
          const future = k > s.today;
          const m = moodByDay[k];
          const isPicked = k === picked;
          return (
            <button key={k} disabled={future} onClick={() => setPicked(isPicked ? null : k)}
              aria-label={`${fmt(d, { month: "long", day: "numeric" })}: ${v ? v[0] : 0} ideas`}
              className="flex flex-col items-center gap-0.5 py-0.5 disabled:opacity-30">
              <span className="w-8 h-8 md:w-9 md:h-9 rounded-full flex items-center justify-center text-[12px] tabular-nums font-medium"
                style={{
                  backgroundColor: v ? `color-mix(in oklab, var(--primary) ${shade(v[0])}%, transparent)` : "transparent",
                  color: v && shade(v[0]) >= 72 ? "var(--primary-foreground)" : fg,
                  outline: isPicked ? `2px solid ${fg}` : k === s.today ? "1.5px solid var(--primary)" : "none",
                  outlineOffset: 1,
                }}>
                {d.getDate()}
              </span>
              <span className="w-1.5 h-1.5 rounded-full"
                style={{ backgroundColor: m ? colorForValue(m.sum / m.n) : "transparent" }} />
            </button>
          );
        })}
      </div>

      <div className="mt-2 min-h-[34px] flex items-center justify-between gap-2">
        {picked && pv ? (
          <p className="text-xs" style={{ color: fg }}>
            <span className="font-semibold">{fmt(parseDay(picked), { weekday: "short", month: "short", day: "numeric" })}</span>
            <span style={{ color: muted }}>
              {" "}· {pv[0]} idea{pv[0] === 1 ? "" : "s"} · {pv[1].toLocaleString()} words
              {pm && <> · felt <span style={{ color: colorForValue(pm.sum / pm.n) }}>{labelForValue(pm.sum / pm.n).toLowerCase()}</span>
                {pm.words.length > 0 && ` (${pm.words.slice(0, 3).join(", ").toLowerCase()})`}</>}
            </span>
          </p>
        ) : (
          <div className="flex items-center gap-3 text-[10px]" style={{ color: muted }}>
            <span className="flex items-center gap-1">
              <span className="w-3 h-3 rounded-full" style={{ backgroundColor: "color-mix(in oklab, var(--primary) 72%, transparent)" }} />
              wrote (darker = more)
            </span>
            <span className="flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: colorForValue(6) }} /> mood
            </span>
          </div>
        )}
        {picked && pv && pv[0] > 0 && (
          <Link href={`/recap/${picked}`} className="text-xs font-semibold whitespace-nowrap" style={{ color: "var(--primary)" }}>
            Open day →
          </Link>
        )}
      </div>
    </ChartCard>
  );
}

// ---------------------------------------------------------------- mood

const MOOD_RANGES = { W: 7, M: 30, "3M": 91, "6M": 182, Y: 365, All: 3650 } as const;
type MoodRange = keyof typeof MOOD_RANGES;

type Bucket = { key: string; caption: string; tick?: string; avg: number; min: number; max: number; n: number; words: [string, number][] };

function bucketMoods(moods: Mood[], range: MoodRange, from: Date, to: Date): Bucket[] {
  const keyOf = (d: Date) =>
    range === "W" || range === "M" ? iso(d) : range === "3M" || range === "6M" ? iso(mondayOf(d)) : iso(d).slice(0, 7);
  const map = new Map<string, Mood[]>();
  for (const m of moods) {
    const d = parseDay(m.timestamp.slice(0, 10));
    if (d < from || d > to) continue;
    const k = keyOf(d);
    if (!map.has(k)) map.set(k, []);
    map.get(k)!.push(m);
  }
  // Every slot in the window, empty ones included, so the x axis is honest time.
  const slots: string[] = [];
  for (let d = new Date(from); d <= to; d = addDays(d, 1)) {
    const k = keyOf(d);
    if (slots[slots.length - 1] !== k) slots.push(k);
  }
  let prevMonth = "";
  return slots.map((k, i) => {
    const ms = map.get(k) ?? [];
    const vals = ms.map((m) => m.mood_value);
    const counts = new Map<string, number>();
    for (const m of ms) if (m.label) counts.set(m.label, (counts.get(m.label) ?? 0) + 1);
    const d = k.length === 7 ? new Date(+k.slice(0, 4), +k.slice(5, 7) - 1, 1) : parseDay(k);
    const monthKey = iso(d).slice(0, 7);
    let tick: string | undefined;
    let caption: string;
    if (range === "W") { tick = fmt(d, { weekday: "short" }); caption = fmt(d, { weekday: "long", month: "short", day: "numeric" }); }
    else if (range === "M") { tick = i % 7 === 0 ? fmt(d, { month: "short", day: "numeric" }) : undefined; caption = fmt(d, { weekday: "long", month: "short", day: "numeric" }); }
    else if (range === "3M" || range === "6M") { tick = monthKey !== prevMonth ? fmt(d, { month: "short" }) : undefined; caption = `Week of ${fmt(d, { month: "short", day: "numeric" })}`; }
    else { tick = range === "Y" ? fmt(d, { month: "narrow" }) : d.getMonth() === 0 || i === 0 ? fmt(d, { month: "short", year: "2-digit" }) : undefined; caption = fmt(d, { month: "long", year: "numeric" }); }
    prevMonth = monthKey;
    return {
      key: k, caption, tick,
      avg: vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0,
      min: vals.length ? Math.min(...vals) : 0,
      max: vals.length ? Math.max(...vals) : 0,
      n: vals.length,
      words: [...counts.entries()].sort((a, b) => b[1] - a[1]),
    };
  });
}

function MoodPlot({ buckets, active, onActive }: { buckets: Bucket[]; active: number | null; onActive: (i: number | null) => void }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const H = 170, TOP = 8, BOTTOM = 18, LEFT = 62;
  const ih = H - TOP - BOTTOM;
  const iw = Math.max(1, w - LEFT);
  const slot = iw / Math.max(1, buckets.length);
  const y = (v: number) => TOP + ((7 - v) / 6) * ih;
  const x = (i: number) => LEFT + i * slot + slot / 2;
  const pts = buckets.map((b, i) => ({ b, i })).filter((p) => p.b.n > 0);
  const dot = Math.max(3, Math.min(5, slot / 3));

  const pick = (clientX: number) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box || !buckets.length) return;
    const i = Math.max(0, Math.min(buckets.length - 1, Math.floor((clientX - box.left - LEFT) / slot)));
    // Snap to the nearest slot that has a check-in.
    let best: number | null = null;
    for (const p of pts) if (best == null || Math.abs(p.i - i) < Math.abs(best - i)) best = p.i;
    onActive(best);
  };

  return (
    <div ref={ref} className="relative select-none" style={{ height: H, touchAction: "pan-y" }}
      onPointerMove={(e) => e.pointerType === "mouse" && pick(e.clientX)}
      onPointerDown={(e) => pick(e.clientX)}
      onPointerLeave={(e) => e.pointerType === "mouse" && onActive(null)}>
      {w > 0 && (
        <svg width={w} height={H} style={{ display: "block" }}>
          {[7, 4, 1].map((v) => (
            <g key={v}>
              <line x1={LEFT} x2={w} y1={y(v)} y2={y(v)} stroke="var(--border)"
                strokeDasharray={v === 4 ? undefined : "2 3"} opacity={v === 4 ? 1 : 0.7} />
              <text x={0} y={y(v) + 3} fontSize={9} fill={muted}>
                {v === 7 ? "Pleasant" : v === 4 ? "Neutral" : "Unpleasant"}
              </text>
            </g>
          ))}
          {/* the spread of check-ins in each slot */}
          {pts.map(({ b, i }) => b.max > b.min && (
            <line key={`r${b.key}`} x1={x(i)} x2={x(i)} y1={y(b.max)} y2={y(b.min)}
              stroke={fg} strokeOpacity={0.15} strokeWidth={Math.max(2, Math.min(6, slot * 0.4))} strokeLinecap="round" />
          ))}
          <polyline fill="none" stroke={fg} strokeOpacity={0.35} strokeWidth={1.5} strokeLinejoin="round"
            points={pts.map(({ b, i }) => `${x(i)},${y(b.avg)}`).join(" ")} />
          {active != null && buckets[active]?.n > 0 && (
            <line x1={x(active)} x2={x(active)} y1={TOP} y2={TOP + ih} stroke={fg} strokeOpacity={0.25} />
          )}
          {pts.map(({ b, i }) => (
            <circle key={b.key} cx={x(i)} cy={y(b.avg)} r={active === i ? dot + 1.5 : dot}
              fill={colorForValue(b.avg)} stroke="var(--card)" strokeWidth={2} />
          ))}
          {buckets.map((b, i) => b.tick && (
            <text key={`t${b.key}`} y={H - 4} fontSize={9} fill={muted} {...tickPos(x(i), w, LEFT)}>{b.tick}</text>
          ))}
        </svg>
      )}
    </div>
  );
}

export function MoodTrend() {
  const [range, setRange] = useState<MoodRange>("M");
  const [active, setActive] = useState<number | null>(null);
  const days = MOOD_RANGES[range];
  // Twice the window, so the previous period can be compared.
  const moods = useMoodRange(range === "All" ? 3650 : days * 2);

  const view = useMemo(() => {
    if (!moods) return null;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    let from = addDays(today, -(days - 1));
    if (range === "All" && moods.length) from = parseDay(moods[0].timestamp.slice(0, 10));
    const prevFrom = addDays(from, -days);
    const inRange = moods.filter((m) => parseDay(m.timestamp.slice(0, 10)) >= from);
    const before = range === "All" ? [] : moods.filter((m) => { const d = parseDay(m.timestamp.slice(0, 10)); return d >= prevFrom && d < from; });
    const avg = (ms: Mood[]) => (ms.length ? ms.reduce((a, m) => a + m.mood_value, 0) / ms.length : null);
    const counts = new Map<string, number>();
    for (const m of inRange) if (m.label) counts.set(m.label, (counts.get(m.label) ?? 0) + 1);
    return {
      buckets: bucketMoods(moods, range, from, today),
      avg: avg(inRange), prevAvg: avg(before), n: inRange.length,
      words: [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6),
    };
  }, [moods, range, days]);

  const a = active != null && view ? view.buckets[active] : null;
  const spanLabel = { W: "last 7 days", M: "last 30 days", "3M": "last 3 months", "6M": "last 6 months", Y: "last 12 months", All: "all time" }[range];
  const diff = view?.avg != null && view.prevAvg != null ? view.avg - view.prevAvg : null;

  return (
    <ChartCard>
      <div className="mb-3"><Segmented options={Object.keys(MOOD_RANGES) as MoodRange[]} value={range} onChange={(r) => { setRange(r); setActive(null); }} /></div>
      {!view ? (
        <p className="text-xs py-16 text-center" style={{ color: muted }}>Loading…</p>
      ) : view.n === 0 ? (
        <p className="text-xs py-16 text-center" style={{ color: muted }}>No check-ins in the {spanLabel}. Tap the smile at the top to log one.</p>
      ) : (
        <>
          <div className="min-h-[52px] mb-2">
            {a ? (
              <>
                <p className="text-[11px]" style={{ color: muted }}>{a.caption} · {a.n} check-in{a.n === 1 ? "" : "s"}</p>
                <p className="text-lg font-bold leading-tight" style={{ color: colorForValue(a.avg) }}>{labelForValue(a.avg)}</p>
                {a.words.length > 0 && (
                  <p className="text-[11px]" style={{ color: fg }}>{a.words.slice(0, 4).map(([w]) => w).join(", ")}</p>
                )}
              </>
            ) : (
              <>
                <p className="text-[11px]" style={{ color: muted }}>Average, {spanLabel} · {view.n} check-in{view.n === 1 ? "" : "s"}</p>
                <p className="leading-tight">
                  <span className="text-lg font-bold" style={{ color: colorForValue(view.avg!) }}>{labelForValue(view.avg!)}</span>
                  {diff != null && Math.abs(diff) >= 0.1 && (
                    <span className="ml-2 text-[11px] font-semibold" style={{ color: muted }}>
                      {diff > 0 ? "▲ better" : "▼ lower"} than the {days} days before
                    </span>
                  )}
                </p>
              </>
            )}
          </div>
          <MoodPlot buckets={view.buckets} active={active} onActive={setActive} />
          {view.words.length > 0 && (
            <div className="mt-3">
              <p className="text-[10px] uppercase tracking-wider mb-1.5" style={{ color: muted }}>Most felt</p>
              <div className="space-y-1">
                {view.words.map(([w, n]) => (
                  <div key={w} className="flex items-center gap-2 text-xs">
                    <span className="w-24 truncate" style={{ color: fg }}>{w}</span>
                    <div className="flex-1 h-1.5 rounded-full" style={{ backgroundColor: "var(--muted)" }}>
                      <div className="h-full rounded-full" style={{ width: `${(n / view.words[0][1]) * 100}%`, backgroundColor: "var(--primary)" }} />
                    </div>
                    <span className="w-6 text-right tabular-nums" style={{ color: muted }}>{n}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </ChartCard>
  );
}

// ---------------------------------------------------------------- when you write

export function WhenYouWrite({ s }: { s: StatsOverview }) {
  const [mode, setMode] = useState<"Time of day" | "Weekday">("Time of day");
  const [active, setActive] = useState<number | null>(null);
  const hourLabel = (h: number) => `${h % 12 || 12}${h < 12 ? "am" : "pm"}`;
  const bars: Bar[] = mode === "Time of day"
    ? s.hours.map((v, h) => ({ key: `h${h}`, value: v, tick: h % 6 === 0 ? hourLabel(h) : undefined, caption: `${hourLabel(h)}–${hourLabel((h + 1) % 24)}` }))
    : s.dow.map((v, d) => ({ key: `d${d}`, value: v, tick: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][d],
        caption: ["Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"][d] }));
  const total = bars.reduce((x, b) => x + b.value, 0) || 1;
  const top = bars.reduce((best, b, i) => (b.value > bars[best].value ? i : best), 0);
  const show = active ?? top;
  return (
    <ChartCard>
      <div className="mb-3 w-[200px]"><Segmented options={["Time of day", "Weekday"] as const} value={mode} onChange={(m) => { setMode(m); setActive(null); }} /></div>
      <Readout value={`${Math.round((bars[show].value / total) * 100)}%`} unit="of your ideas"
        caption={active == null ? `Most often: ${bars[top].caption}` : bars[show].caption} />
      <Bars bars={bars} height={120} active={active} onActive={setActive} />
    </ChartCard>
  );
}
