"use client";

import { useSyncExternalStore } from "react";
import {
  acquireSummaryLock,
  isSummaryInflight,
  releaseSummaryLock,
  subscribeSummaryLock,
} from "@/lib/summary-lock";
import Link from "next/link";
import useSWR, { mutate as globalMutate } from "swr";
import { Sparkles, ChevronRight } from "lucide-react";
import {
  fetchAllDailySummaries,
  fetchDailySummary,
  fetchIdeasByDate,
  generateDailySummary,
  type DailySummaryEntry,
} from "@/lib/api";
import { formatDate } from "@/lib/utils/dates";
import { Skeleton } from "@/components/ui/skeleton";
import { haptics } from "@/lib/haptics";
import { toast } from "sonner";
import { useMoods } from "@/lib/hooks/use-moods";
import type { Mood } from "@/lib/types";
import { colorForValue } from "@/lib/mood";

function getTodayKey() {
  return new Date().toLocaleDateString("en-CA");
}

function descriptorCounts(moods: Mood[], date: string): { word: string; count: number; value: number }[] {
  const counts: Record<string, { count: number; value: number }> = {};
  for (const m of moods) {
    if (m.timestamp.startsWith(date) && m.label) {
      if (!counts[m.label]) counts[m.label] = { count: 0, value: m.mood_value };
      counts[m.label].count += 1;
    }
  }
  return Object.entries(counts)
    .map(([word, { count, value }]) => ({ word, count, value }))
    .sort((a, b) => b.count - a.count);
}

function DescriptorRow({ descriptors }: { descriptors: { word: string; count: number; value: number }[] }) {
  if (descriptors.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5 mt-3 pt-3" style={{ borderTop: "1px solid var(--border)" }}>
      {descriptors.map(({ word, count, value }) => (
        <span
          key={word}
          className="text-[11px] px-2 py-0.5 rounded-full font-medium"
          style={{
            backgroundColor: `${colorForValue(value)}18`,
            color: colorForValue(value),
            border: `1px solid ${colorForValue(value)}40`,
          }}
        >
          {word}{count > 1 ? ` ×${count}` : ""}
        </span>
      ))}
    </div>
  );
}

function SummaryCard({ entry, descriptors = [] }: { entry: DailySummaryEntry; descriptors?: { word: string; count: number; value: number }[] }) {
  return (
    <Link
      href={`/recap/${entry.date}`}

      prefetch={true}
      onClick={() => {
        haptics.tap();
        // Pre-populate the detail page's SWR cache so the summary renders
        // instantly instead of showing a skeleton while re-fetching.
        globalMutate(["daily-summary", entry.date], {
          date: entry.date,
          summary: entry.summary,
          idea_count: entry.idea_count,
          created_at: entry.created_at,
          cached: true,
        }, { revalidate: false });
        // Kick off the ideas fetch early — the detail page will get a cache hit.
        globalMutate(["ideas-by-date", entry.date], fetchIdeasByDate(entry.date), { revalidate: false });
      }}
      className="block rounded-xl p-3.5 active:opacity-70 transition-opacity"
      style={{
        backgroundColor: "var(--card)",
        border: "1px solid var(--border)",
      }}
    >
      <div className="flex items-center justify-between mb-2">
        <span
          className="text-[11px] font-bold uppercase tracking-widest"
          style={{ color: "var(--muted-foreground)" }}
        >
          {formatDate(`${entry.date} 00:00:00`)}
        </span>
        <div className="flex items-center gap-1.5">
          <span
            className="text-[10px] font-medium"
            style={{ color: "var(--muted-foreground)", opacity: 0.6 }}
          >
            {entry.idea_count} {entry.idea_count === 1 ? "idea" : "ideas"}
          </span>
          <ChevronRight size={14} style={{ color: "var(--muted-foreground)" }} />
        </div>
      </div>
      <p
        className="text-sm leading-relaxed whitespace-pre-wrap line-clamp-3"
        style={{ color: "var(--foreground)" }}
      >
        {entry.summary}
      </p>
      <DescriptorRow descriptors={descriptors} />
    </Link>
  );
}

function TodayCard() {
  const today = getTodayKey();
  const { data, mutate, isLoading } = useSWR(["daily-summary", today], () =>
    fetchDailySummary(today),
  );
  const { data: moodData } = useMoods(1);
  const todayDescriptors = descriptorCounts(moodData?.moods ?? [], today);
  // Module-level lock keyed by date — survives component re-mounts so tab
  // switches can't let the user fire a second concurrent request.
  const generating = useSyncExternalStore(
    subscribeSummaryLock,
    () => isSummaryInflight(today),
    () => false,
  );

  const run = async (force: boolean) => {
    if (!acquireSummaryLock(today)) return;
    haptics.tap();
    try {
      const result = await generateDailySummary(force, today);
      await mutate(result, { revalidate: false });
      globalMutate("daily-summaries-all").catch(() => {});
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Summary failed");
    } finally {
      releaseSummaryLock(today);
    }
  };

  if (isLoading) return <Skeleton className="h-20 w-full rounded-xl" />;

  const hasSummary = !!data?.summary;
  const showLoadingCard = generating;

  return (
    <div className="space-y-2">
      {/* Always-visible action button — lets the user (re)generate today's
          recap without needing to click into the detail page. Label flips to
          "Regenerate" once a summary exists. */}
      <button
        onClick={() => run(hasSummary)}
        disabled={generating}
        className="w-full flex items-center justify-center gap-2 py-3 rounded-xl text-xs font-semibold active:opacity-60"
        style={{
          backgroundColor: hasSummary ? "var(--card)" : "var(--foreground)",
          color: hasSummary ? "var(--foreground)" : "var(--background)",
          border: hasSummary ? "1px solid var(--border)" : "none",
          opacity: generating ? 0.5 : 1,
        }}
      >
        <Sparkles size={14} />
        {generating
          ? "Summarizing today…"
          : hasSummary
            ? "Regenerate today’s recap"
            : "Generate today’s recap"}
      </button>

      {showLoadingCard && (
        <div
          className="rounded-xl p-3.5"
          style={{
            backgroundColor: "var(--card)",
            border: "1px solid var(--border)",
          }}
        >
          <div className="flex items-center justify-between mb-2">
            <span
              className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest"
              style={{ color: "var(--muted-foreground)" }}
            >
              <Sparkles
                size={11}
                style={{ animation: "pulse 1.2s ease-in-out infinite" }}
              />
              {hasSummary ? "Regenerating…" : "Summarizing today…"}
            </span>
          </div>
          <div className="space-y-2">
            <Skeleton className="h-3 w-full rounded" />
            <Skeleton className="h-3 w-[92%] rounded" />
            <Skeleton className="h-3 w-[78%] rounded" />
          </div>
        </div>
      )}

      {!showLoadingCard && hasSummary && (
        <SummaryCard
          entry={{
            date: today,
            summary: data.summary!,
            idea_count: data.idea_count ?? 0,
            created_at: data.created_at ?? "",
          }}
          descriptors={todayDescriptors}
        />
      )}
    </div>
  );
}

export function SummariesView() {
  const { data, isLoading } = useSWR("daily-summaries-all", () => fetchAllDailySummaries());
  const summaries = data?.summaries ?? [];
  const today = getTodayKey();
  const pastSummaries = summaries.filter((s) => s.date !== today);
  const { data: moodData } = useMoods(30);
  const allMoods = moodData?.moods ?? [];

  return (
    <div className="space-y-3 pt-2 pb-4">
      <TodayCard />

      {isLoading && (
        <>
          <Skeleton className="h-28 w-full rounded-xl" />
          <Skeleton className="h-28 w-full rounded-xl" />
        </>
      )}

      {!isLoading && pastSummaries.length === 0 && (
        <div className="text-center py-16" style={{ color: "var(--muted-foreground)" }}>
          <Sparkles size={24} className="mx-auto mb-3 opacity-40" />
          <p className="text-sm">No past summaries yet.</p>
        </div>
      )}

      {pastSummaries.map((s) => (
        <SummaryCard key={s.date} entry={s} descriptors={descriptorCounts(allMoods, s.date)} />
      ))}
    </div>
  );
}
