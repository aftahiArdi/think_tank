"use client";

import { useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { fetchDayCounts, type DateRange } from "@/lib/api";
import { haptics } from "@/lib/haptics";
import {
  MONTHS_LONG,
  PRESETS,
  countWithin,
  densityOf,
  formatRange,
  fromKey,
  isWithin,
  monthGrid,
  normalizeRange,
  todayKey,
  toKey,
  type DayKey,
} from "@/lib/utils/date-range";

interface DateRangeSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Currently applied range, or null when the feed isn't filtered. */
  range: DateRange | null;
  onApply: (range: DateRange) => void;
  onClear: () => void;
}

const WEEKDAYS = ["S", "M", "T", "W", "T", "F", "S"];

// Dot opacity per density bucket. 0 renders no dot at all.
const DENSITY_OPACITY = [0, 0.3, 0.6, 1];

export function DateRangeSheet({
  open,
  onOpenChange,
  range,
  onApply,
  onClear,
}: DateRangeSheetProps) {
  // Pending selection — nothing hits the feed until Apply. `anchor` is the first
  // tap of a two-tap range; while it's set the grid previews from anchor→hover.
  const [anchor, setAnchor] = useState<DayKey | null>(null);
  const [pending, setPending] = useState<DateRange | null>(null);
  const [cursor, setCursor] = useState(() => {
    const base = range ? fromKey(range.to) : new Date();
    return { year: base.getFullYear(), month: base.getMonth() };
  });

  // Day counts drive the density dots and the footer count. Fetched once and
  // kept in SWR's cache — it's a single small GROUP BY over the user's ideas.
  const { data: countsResp } = useSWR(open ? "day-counts" : null, fetchDayCounts, {
    revalidateOnMount: true,
  });
  const counts = useMemo(() => countsResp?.counts ?? {}, [countsResp]);

  // Reset to the applied range each time the sheet opens so a cancelled edit
  // never leaks into the next open.
  useEffect(() => {
    if (!open) return;
    document.body.style.overflow = "hidden";
    setAnchor(null);
    setPending(range);
    const base = range ? fromKey(range.to) : new Date();
    setCursor({ year: base.getFullYear(), month: base.getMonth() });
    return () => {
      document.body.style.overflow = "";
    };
  }, [open, range]);

  const today = todayKey();

  // Clamp month navigation to the span that actually has ideas, so the user
  // can't page endlessly into empty months.
  const [firstKey, lastKey] = useMemo(() => {
    const keys = Object.keys(counts);
    if (keys.length === 0) return [today, today];
    keys.sort();
    return [keys[0], keys[keys.length - 1]];
  }, [counts, today]);

  const cells = useMemo(() => monthGrid(cursor.year, cursor.month), [cursor]);

  const monthStart = toKey(new Date(cursor.year, cursor.month, 1));
  const monthEnd = toKey(new Date(cursor.year, cursor.month + 1, 0));
  const canGoBack = monthStart > firstKey;
  const canGoForward = monthEnd < lastKey;

  const step = (delta: number) => {
    haptics.tap();
    setCursor((c) => {
      const d = new Date(c.year, c.month + delta, 1);
      return { year: d.getFullYear(), month: d.getMonth() };
    });
  };

  const handleDayTap = (key: DayKey) => {
    haptics.tap();
    if (anchor === null) {
      // First tap — start a new selection collapsed onto the tapped day.
      setAnchor(key);
      setPending({ from: key, to: key });
    } else {
      // Second tap — close the range. normalizeRange handles a backwards drag.
      setPending(normalizeRange(anchor, key));
      setAnchor(null);
    }
  };

  const applyPreset = (build: (t?: DayKey) => DateRange) => {
    haptics.tap();
    const next = build(today);
    setAnchor(null);
    setPending(next);
    const d = fromKey(next.to);
    setCursor({ year: d.getFullYear(), month: d.getMonth() });
  };

  const pendingCount = countWithin(counts, pending);

  if (!open) return null;

  return (
    <>
      <div
        className="fixed inset-0 z-40"
        style={{ backgroundColor: "rgba(0,0,0,0.5)" }}
        onClick={() => onOpenChange(false)}
      />

      <div
        className="fixed left-0 right-0 bottom-0 z-50 rounded-t-2xl flex flex-col"
        style={{
          backgroundColor: "var(--background)",
          maxHeight: "88dvh",
          borderTop: "1px solid var(--border)",
          overflow: "hidden",
          paddingBottom: "env(safe-area-inset-bottom)",
        }}
      >
        {/* Drag handle */}
        <div className="flex justify-center pt-3 pb-2 flex-shrink-0">
          <div className="w-9 h-1 rounded-full" style={{ backgroundColor: "var(--border)" }} />
        </div>

        {/* Header */}
        <div className="flex items-center justify-between px-4 pb-3 flex-shrink-0">
          <span className="text-base font-semibold" style={{ color: "var(--foreground)" }}>
            {pending ? formatRange(pending) : "Pick a date range"}
          </span>
          <button
            onClick={() => onOpenChange(false)}
            aria-label="Close"
            className="tap w-7 h-7 rounded-full flex items-center justify-center"
            style={{ backgroundColor: "var(--muted)" }}
          >
            <X size={14} style={{ color: "var(--muted-foreground)" }} />
          </button>
        </div>

        <div className="px-4 overflow-y-auto flex-1">
          {/* Presets */}
          <div className="flex gap-2 pb-4">
            {PRESETS.map((p) => {
              const preset = p.build(today);
              const active =
                pending?.from === preset.from && pending?.to === preset.to;
              return (
                <button
                  key={p.label}
                  onClick={() => applyPreset(p.build)}
                  className="flex-1 py-2 rounded-lg text-[11px] font-semibold"
                  style={{
                    backgroundColor: active ? "var(--foreground)" : "var(--card)",
                    color: active ? "var(--background)" : "var(--muted-foreground)",
                    border: "1px solid var(--border)",
                  }}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          {/* Month navigation */}
          <div className="flex items-center justify-between pb-3">
            <button
              onClick={() => step(-1)}
              disabled={!canGoBack}
              aria-label="Previous month"
              className="w-8 h-8 rounded-full flex items-center justify-center"
              style={{ backgroundColor: "var(--muted)", opacity: canGoBack ? 1 : 0.3 }}
            >
              <ChevronLeft size={16} style={{ color: "var(--muted-foreground)" }} />
            </button>
            <span className="text-sm font-semibold" style={{ color: "var(--foreground)" }}>
              {MONTHS_LONG[cursor.month]} {cursor.year}
            </span>
            <button
              onClick={() => step(1)}
              disabled={!canGoForward}
              aria-label="Next month"
              className="w-8 h-8 rounded-full flex items-center justify-center"
              style={{ backgroundColor: "var(--muted)", opacity: canGoForward ? 1 : 0.3 }}
            >
              <ChevronRight size={16} style={{ color: "var(--muted-foreground)" }} />
            </button>
          </div>

          {/* Weekday header */}
          <div className="grid grid-cols-7 pb-1">
            {WEEKDAYS.map((w, i) => (
              <div
                key={i}
                className="text-center text-[10px] font-bold uppercase tracking-wider"
                style={{ color: "var(--muted-foreground)", opacity: 0.5 }}
              >
                {w}
              </div>
            ))}
          </div>

          {/* Day grid */}
          <div className="grid grid-cols-7 gap-y-1 pb-4">
            {cells.map((cell) => {
              const selected = isWithin(cell.key, pending);
              const isEdge =
                pending && (cell.key === pending.from || cell.key === pending.to);
              const density = densityOf(counts[cell.key]);
              const isToday = cell.key === today;
              const future = cell.key > today;

              return (
                <button
                  key={cell.key}
                  onClick={() => handleDayTap(cell.key)}
                  disabled={future}
                  className="relative h-10 flex flex-col items-center justify-center rounded-lg"
                  style={{
                    // Edges get the solid pill; interior days get a soft fill so
                    // the span reads as one continuous selection.
                    backgroundColor: isEdge
                      ? "var(--foreground)"
                      : selected
                        ? "var(--muted)"
                        : "transparent",
                    color: isEdge
                      ? "var(--background)"
                      : cell.inMonth
                        ? "var(--foreground)"
                        : "var(--muted-foreground)",
                    opacity: future ? 0.25 : cell.inMonth ? 1 : 0.4,
                  }}
                >
                  <span
                    className="text-[13px] leading-none"
                    style={{
                      fontWeight: isToday ? 800 : 500,
                      textDecoration: isToday ? "underline" : undefined,
                    }}
                  >
                    {cell.day}
                  </span>
                  {/* Density dot — how much was captured that day. */}
                  <span
                    className="mt-1 w-1 h-1 rounded-full"
                    style={{
                      backgroundColor: isEdge ? "var(--background)" : "var(--foreground)",
                      opacity: density === 0 ? 0 : DENSITY_OPACITY[density],
                    }}
                  />
                </button>
              );
            })}
          </div>
        </div>

        {/* Footer */}
        <div
          className="flex items-center gap-2 px-4 py-3 flex-shrink-0"
          style={{ borderTop: "1px solid var(--border)" }}
        >
          <span className="text-[11px] flex-1" style={{ color: "var(--muted-foreground)" }}>
            {pending
              ? `${pendingCount} ${pendingCount === 1 ? "idea" : "ideas"}`
              : "No range selected"}
          </span>
          {range && (
            <button
              onClick={() => {
                haptics.tap();
                onClear();
                onOpenChange(false);
              }}
              className="px-4 py-2 rounded-lg text-xs font-semibold"
              style={{
                backgroundColor: "var(--card)",
                color: "var(--muted-foreground)",
                border: "1px solid var(--border)",
              }}
            >
              Clear
            </button>
          )}
          <button
            onClick={() => {
              if (!pending) return;
              haptics.success();
              onApply(pending);
              onOpenChange(false);
            }}
            disabled={!pending}
            className="px-5 py-2 rounded-lg text-xs font-semibold"
            style={{
              backgroundColor: "var(--foreground)",
              color: "var(--background)",
              opacity: pending ? 1 : 0.4,
            }}
          >
            Apply
          </button>
        </div>
      </div>
    </>
  );
}
