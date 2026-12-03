"use client";

// Monthly Wrapped: a month in review as tap-through story slides. Tap the right
// side (or →) for next, left side (←) for back; slides auto-advance unless you
// hold. Data is one small request: GET /stats/wrapped?month=YYYY-MM.

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import { X, Loader2, ChevronDown, PenLine } from "lucide-react";
import { fetchWrapped, type Wrapped as WrappedData } from "@/lib/api";
import { bookProgress, pages, BOOKS } from "@/lib/books";
import { openReflect } from "@/lib/reflect-events";
import { feedViewState } from "@/lib/feed-view-state";

const DAY_NAMES = ["Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"];
const SLIDE_MS = 6500;

function monthName(m: string, opts: Intl.DateTimeFormatOptions = { month: "long" }) {
  const [y, mo] = m.split("-").map(Number);
  return new Date(y, mo - 1, 1).toLocaleDateString("en-US", opts);
}

function prettyDate(d: string) {
  const [y, m, day] = d.split("-").map(Number);
  return new Date(y, m - 1, day).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
}

function Big({ children }: { children: React.ReactNode }) {
  return <p className="text-[44px] leading-[1.02] font-black tracking-tight tabular-nums">{children}</p>;
}

function Eyebrow({ children }: { children: React.ReactNode }) {
  return <p className="text-[12px] font-semibold uppercase tracking-[0.16em] mb-3" style={{ opacity: 0.7 }}>{children}</p>;
}

function Sub({ children }: { children: React.ReactNode }) {
  return <p className="text-[17px] leading-snug mt-4" style={{ opacity: 0.85 }}>{children}</p>;
}

function Quote({ note, label }: { note: NonNullable<WrappedData["longest_note"]>; label: string }) {
  return (
    <div className="mt-6 rounded-2xl p-4" style={{ backgroundColor: "rgba(0,0,0,0.22)" }}>
      <p className="text-[11px] uppercase tracking-wider mb-2" style={{ opacity: 0.6 }}>{label}</p>
      <p className="text-[15px] leading-relaxed whitespace-pre-wrap">{note.snippet}</p>
      <Link href={`/ideas/${note.id}`} onClick={(e) => e.stopPropagation()}
        className="inline-block mt-3 text-[12px] font-semibold underline underline-offset-4" style={{ opacity: 0.8 }}>
        Open note
      </Link>
    </div>
  );
}

function MonthGrid({ w }: { w: WrappedData }) {
  const [y, m] = w.month.split("-").map(Number);
  const first = new Date(y, m - 1, 1);
  const days = new Date(y, m, 0).getDate();
  const lead = (first.getDay() + 6) % 7;
  const max = Math.max(1, ...Object.values(w.per_day ?? {}).map((v) => v[0]));
  return (
    <div className="grid grid-cols-7 gap-1.5 mt-6 max-w-[280px]">
      {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => (
        <span key={i} className="text-[10px] text-center" style={{ opacity: 0.55 }}>{d}</span>
      ))}
      {Array.from({ length: lead }, (_, i) => <span key={`l${i}`} />)}
      {Array.from({ length: days }, (_, i) => {
        const key = `${w.month}-${String(i + 1).padStart(2, "0")}`;
        const v = w.per_day?.[key]?.[0] ?? 0;
        return (
          <div key={key} className="aspect-square rounded-md flex items-center justify-center text-[10px] font-semibold"
            style={{
              backgroundColor: v ? `rgba(255,255,255,${0.35 + 0.6 * (v / max)})` : "rgba(255,255,255,0.1)",
              color: v ? "#111" : "rgba(255,255,255,0.5)",
            }}>
            {i + 1}
          </div>
        );
      })}
    </div>
  );
}

function buildSlides(w: WrappedData) {
  const name = monthName(w.month);
  const slides: { bg: string; body: React.ReactNode }[] = [];
  const words = w.words ?? 0;
  const ideas = w.ideas ?? 0;
  const delta = words - w.previous.words;
  const book = bookProgress(words);
  const shortest = BOOKS[0];

  slides.push({
    bg: "linear-gradient(160deg, #3b0764, #1e1b4b 55%, #0b0b12)",
    body: (
      <>
        <Eyebrow>Think Tank Wrapped</Eyebrow>
        <p className="text-[56px] leading-none font-black tracking-tight">{name}</p>
        <Sub>{w.is_current ? "So far this month. " : ""}Let&apos;s look at what was on your mind.</Sub>
      </>
    ),
  });

  slides.push({
    bg: "linear-gradient(160deg, #065f46, #064e3b 50%, #0b0f0d)",
    body: (
      <>
        <Eyebrow>You wrote</Eyebrow>
        <Big>{words.toLocaleString()}<br />words</Big>
        <Sub>
          across {ideas} note{ideas === 1 ? "" : "s"}. That&apos;s about {pages(words)} page{pages(words) === 1 ? "" : "s"} of a book
          {words < shortest.words ? `, ${Math.round((words / shortest.words) * 100)}% of ${shortest.title}.` : book.passed.length ? `. Longer than ${book.passed[book.passed.length - 1].title}.` : "."}
        </Sub>
        {w.previous.words > 0 && (
          <p className="text-[13px] mt-5 self-start px-3 py-1.5 rounded-full" style={{ backgroundColor: "rgba(255,255,255,0.14)" }}>
            {delta >= 0 ? "▲" : "▼"} {Math.abs(delta).toLocaleString()} words vs {monthName(prevMonth(w.month))}
          </p>
        )}
      </>
    ),
  });

  slides.push({
    bg: "linear-gradient(160deg, #9a3412, #7c2d12 50%, #120a07)",
    body: (
      <>
        <Eyebrow>You showed up</Eyebrow>
        <Big>{w.active_days} of {w.days_in_month}<br />days</Big>
        <Sub>
          Longest run: {w.longest_run} day{w.longest_run === 1 ? "" : "s"} in a row.
        </Sub>
        <MonthGrid w={w} />
      </>
    ),
  });

  if (w.busiest_day) {
    const tod = { morning: "a morning", afternoon: "an afternoon", evening: "an evening", night: "a late-night" }[w.time_of_day ?? "evening"];
    slides.push({
      bg: "linear-gradient(160deg, #1e3a8a, #172554 55%, #070a14)",
      body: (
        <>
          <Eyebrow>Your rhythm</Eyebrow>
          <Big>You&apos;re {tod} thinker</Big>
          <Sub>
            {DAY_NAMES[w.top_weekday ?? 0]} were your day. Your biggest one was {prettyDate(w.busiest_day.date)}:{" "}
            {w.busiest_day.ideas} note{w.busiest_day.ideas === 1 ? "" : "s"}, {w.busiest_day.words.toLocaleString()} words.
          </Sub>
        </>
      ),
    });
  }

  if (w.mood) {
    slides.push({
      bg: "linear-gradient(160deg, #831843, #500724 55%, #12060b)",
      body: (
        <>
          <Eyebrow>How it felt</Eyebrow>
          <Big>{w.mood.average_label}</Big>
          <Sub>
            Your average across {w.mood.count} check-in{w.mood.count === 1 ? "" : "s"} ({w.mood.average}/7).
            {w.mood.top_label ? ` The word you reached for most: “${w.mood.top_label}”.` : ""}
          </Sub>
        </>
      ),
    });
  }

  const extras = [
    w.replies ? `${w.replies} repl${w.replies === 1 ? "y" : "ies"} to past you` : null,
    w.prompts_answered ? `${w.prompts_answered} prompt${w.prompts_answered === 1 ? "" : "s"} answered` : null,
    w.starred ? `${w.starred} starred` : null,
  ].filter(Boolean);
  if ((w.top_tags?.length ?? 0) > 0 || extras.length > 0) {
    slides.push({
      bg: "linear-gradient(160deg, #115e59, #134e4a 55%, #06100f)",
      body: (
        <>
          <Eyebrow>What took up space</Eyebrow>
          {(w.top_tags?.length ?? 0) > 0 ? (
            <div className="space-y-2.5">
              {w.top_tags!.map((t, i) => (
                <p key={t.name} className="text-[30px] font-black leading-tight">
                  <span style={{ opacity: 0.5 }}>{i + 1}.</span> {t.name}
                  <span className="text-[15px] font-medium" style={{ opacity: 0.6 }}> · {t.count}</span>
                </p>
              ))}
            </div>
          ) : (
            <Big>Reflection</Big>
          )}
          {extras.length > 0 && <Sub>{extras.join(" · ")}</Sub>}
        </>
      ),
    });
  }

  if (w.longest_note) {
    slides.push({
      bg: "linear-gradient(160deg, #4c1d95, #2e1065 55%, #0b0714)",
      body: (
        <>
          <Eyebrow>Your deepest dive</Eyebrow>
          <Big>{w.longest_note.words.toLocaleString()} words</Big>
          <Sub>in one note, on {prettyDate(w.longest_note.timestamp.slice(0, 10))}.</Sub>
          <Quote note={w.longest_note} label="It started" />
        </>
      ),
    });
  }

  if (w.first_note && w.last_note) {
    slides.push({
      bg: "linear-gradient(160deg, #374151, #1f2937 55%, #0a0a0b)",
      body: (
        <>
          <Eyebrow>How it started → how it&apos;s going</Eyebrow>
          <Quote note={w.first_note} label={prettyDate(w.first_note.timestamp.slice(0, 10))} />
          <Quote note={w.last_note} label={prettyDate(w.last_note.timestamp.slice(0, 10))} />
        </>
      ),
    });
  }

  return slides;
}

function prevMonth(m: string) {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(y, mo - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function Wrapped({ open, month: initialMonth, onClose }: { open: boolean; month?: string; onClose: () => void }) {
  const [month, setMonth] = useState<string | undefined>(initialMonth);
  // Picks up on the same slide after opening a note from it and coming back.
  const [i, setI] = useState(() => feedViewState.wrapped.slide);
  useEffect(() => {
    feedViewState.wrapped.slide = i;
    if (month) feedViewState.wrapped.month = month;
  }, [i, month]);
  const [paused, setPaused] = useState(false);
  const [picker, setPicker] = useState(false);
  const holdRef = useRef<number | null>(null);

  // Mounted fresh on every open (HomeClient renders it only while open), so
  // the initial state above is the reset.
  const { data, isLoading } = useSWR(open ? ["wrapped", month ?? ""] : null, () => fetchWrapped(month));
  const slides = useMemo(() => (data && !data.empty ? buildSlides(data) : []), [data]);
  const total = slides.length + 1; // + closing slide

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight" || e.key === " ") setI((n) => Math.min(total - 1, n + 1));
      if (e.key === "ArrowLeft") setI((n) => Math.max(0, n - 1));
    };
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = ""; };
  }, [open, onClose, total]);

  if (!open) return null;

  const name = data ? monthName(data.month) : "";
  const isLast = i >= total - 1;
  const current = isLast ? null : slides[i];

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center animate-in fade-in-0 duration-200"
      style={{ backgroundColor: "#000" }} role="dialog" aria-modal="true" aria-label="Monthly Wrapped">
      <div className="relative w-full h-full md:h-[min(92vh,820px)] md:max-w-[440px] md:rounded-3xl overflow-hidden select-none"
        style={{ background: current?.bg ?? "linear-gradient(160deg, #18181b, #09090b)", color: "#fff", transition: "background 0.5s ease" }}
        onPointerDown={() => { holdRef.current = window.setTimeout(() => setPaused(true), 180); }}
        onPointerUp={(e) => {
          if (holdRef.current) clearTimeout(holdRef.current);
          const wasPaused = paused;
          setPaused(false);
          if (wasPaused || picker) return;
          if ((e.target as Element).closest("a,button")) return;
          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
          if (e.clientX - rect.left < rect.width * 0.3) setI((n) => Math.max(0, n - 1));
          else setI((n) => Math.min(total - 1, n + 1));
        }}
        onPointerCancel={() => { if (holdRef.current) clearTimeout(holdRef.current); setPaused(false); }}
      >
        {/* progress */}
        <div className="absolute top-0 inset-x-0 z-10 px-3 flex gap-1" style={{ paddingTop: "max(10px, env(safe-area-inset-top))" }}>
          {Array.from({ length: total }, (_, n) => (
            <div key={n} className="flex-1 h-[3px] rounded-full overflow-hidden" style={{ backgroundColor: "rgba(255,255,255,0.25)" }}>
              <div className="h-full rounded-full"
                style={{
                  backgroundColor: "#fff",
                  width: n < i || (n === i && isLast) ? "100%" : "0%",
                  // Auto-advance is driven by this bar finishing, so holding to
                  // pause freezes both the bar and the advance together.
                  animationName: n === i && !isLast && slides.length ? "tt-wrapped-bar" : "none",
                  animationDuration: `${SLIDE_MS}ms`,
                  animationTimingFunction: "linear",
                  animationFillMode: "forwards",
                  animationPlayState: paused || picker ? "paused" : "running",
                }}
                onAnimationEnd={() => setI((cur) => (cur === n ? Math.min(total - 1, n + 1) : cur))} />
            </div>
          ))}
        </div>
        <div className="absolute inset-x-0 z-10 flex items-center justify-between px-4"
          style={{ top: "calc(max(10px, env(safe-area-inset-top)) + 12px)" }}>
          <button onClick={() => setPicker((v) => !v)} className="flex items-center gap-1 text-[13px] font-semibold">
            {name || "Wrapped"} <ChevronDown size={14} />
          </button>
          <button onClick={onClose} aria-label="Close" className="w-8 h-8 rounded-full flex items-center justify-center"
            style={{ backgroundColor: "rgba(255,255,255,0.15)" }}>
            <X size={16} />
          </button>
        </div>

        {picker && data && (
          <div className="absolute inset-x-4 z-20 rounded-2xl p-2 max-h-[50vh] overflow-y-auto animate-in fade-in-0 slide-in-from-top-2"
            style={{ top: "calc(max(10px, env(safe-area-inset-top)) + 52px)", backgroundColor: "rgba(20,20,24,0.96)", border: "1px solid rgba(255,255,255,0.12)" }}>
            {data.available.map((m) => (
              <button key={m} onClick={() => { setMonth(m); setPicker(false); setI(0); }}
                className="w-full text-left px-3 py-2 rounded-lg text-sm"
                style={{ backgroundColor: m === data.month ? "rgba(255,255,255,0.12)" : "transparent" }}>
                {monthName(m, { month: "long", year: "numeric" })}
              </button>
            ))}
          </div>
        )}

        <div key={`${data?.month}-${i}`} className="absolute inset-0 px-7 flex flex-col justify-center overflow-y-auto animate-in fade-in-0 slide-in-from-bottom-3 duration-500"
          style={{ paddingTop: 80, paddingBottom: 40 }}>
          {isLoading || !data ? (
            <Loader2 className="animate-spin mx-auto" />
          ) : data.empty ? (
            <>
              <Eyebrow>{name}</Eyebrow>
              <Big>A quiet month.</Big>
              <Sub>Nothing written yet. Pick another month above, or start now.</Sub>
            </>
          ) : current ? (
            current.body
          ) : (
            <>
              <Eyebrow>That was {name}</Eyebrow>
              <Big>Now write about it.</Big>
              <Sub>A few lines looking back. Future you will Rewind into this.</Sub>
              <button
                onClick={() => {
                  onClose();
                  openReflect({
                    type: "capture",
                    prompt: `Looking back at ${name}: what are you proud of, what surprised you, and what do you want to leave behind?`,
                  });
                }}
                className="mt-8 flex items-center justify-center gap-2 w-full py-4 rounded-2xl text-[15px] font-bold active:scale-[0.98] transition-transform"
                style={{ backgroundColor: "#fff", color: "#000" }}>
                <PenLine size={17} /> Reflect on {name}
              </button>
              <button onClick={() => setI(0)} className="mt-3 text-[13px] py-2" style={{ opacity: 0.7 }}>Watch again</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
