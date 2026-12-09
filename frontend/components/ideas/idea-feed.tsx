"use client";

import { useMemo, useState, useRef, useEffect, useLayoutEffect, startTransition } from "react";
import { RefreshCw, Sparkles, Type, Image as ImageIcon, PenLine, Video, Mic, CalendarDays, X, Star } from "lucide-react";
import type { Idea } from "@/lib/types";
import { IdeaCard } from "./idea-card";
import { Flashback } from "./flashback";
import { formatDate, todayKey as getTodayKey } from "@/lib/utils/dates";
import { Skeleton } from "@/components/ui/skeleton";
import { haptics } from "@/lib/haptics";
import type { DateRange } from "@/lib/api";
import { formatRange } from "@/lib/utils/date-range";
import { feedViewState } from "@/lib/feed-view-state";

type ViewMode = "today" | "all" | "range" | "starred";
type MediaFilter = "all" | "text" | "image" | "sketch" | "video" | "audio";
/** Something other than an own note on the Starred list; `at` is when it was
 *  starred, "YYYY-MM-DD HH:MM:SS" like idea timestamps so strings sort by time. */
export type StarredExtra = { key: string; at: string; node: React.ReactNode };
type StarredItem = StarredExtra | { key: string; at: string; idea: Idea };

interface IdeaFeedProps {
  ideas: Idea[];
  isLoading: boolean;
  onRefresh?: () => Promise<unknown>;
  onStar?: (id: number, starred: boolean) => void;
  onLoadMore?: () => Promise<unknown> | void;
  hasMore?: boolean;
  /** Applied date range, or null when the feed isn't filtered. */
  range?: DateRange | null;
  onRangePickerOpen?: () => void;
  onRangeClear?: () => void;
  /** Starred ideas across all history (own endpoint); falls back to loaded ones. */
  starredIdeas?: Idea[];
  /** Star toggles while the Starred filter is on (drops unstarred cards). */
  onStarredStar?: (id: number, starred: boolean) => void;
  /** Other starred things (posts saved from the shared feed), merged into the
   *  Starred list by `at`, the time they were starred. */
  starredExtras?: StarredExtra[];
  onViewModeChange?: (mode: ViewMode) => void;
}

const MEDIA_FILTERS: { key: MediaFilter; label: string; icon: typeof Sparkles }[] = [
  { key: "all",    label: "All",    icon: Sparkles },
  { key: "text",   label: "Text",   icon: Type },
  { key: "image",  label: "Photo",  icon: ImageIcon },
  { key: "sketch", label: "Sketch", icon: PenLine },
  { key: "video",  label: "Video",  icon: Video },
  { key: "audio",  label: "Audio",  icon: Mic },
];

// Threshold lowered from 80 → 55: less wrist travel to trigger a refresh,
// matches the "flick" feel of native iOS Mail / Twitter PTR better.
const PULL_THRESHOLD = 55;
// Release easing — slight overshoot bounce when the indicator snaps back home.
const RELEASE_EASE = "cubic-bezier(0.34, 1.56, 0.64, 1)";
const INITIAL_VISIBLE = 30;
const PAGE_SIZE = 15;

export function IdeaFeed({
  ideas,
  isLoading,
  onRefresh,
  onStar,
  onLoadMore,
  hasMore: serverHasMore,
  range = null,
  onRangePickerOpen,
  onRangeClear,
  starredIdeas,
  onStarredStar,
  starredExtras,
  onViewModeChange,
}: IdeaFeedProps) {
  // Initial values come from feedViewState so returning from an idea's detail
  // page lands on the same view instead of resetting to Today.
  const [viewMode, setViewMode] = useState<ViewMode>(() => feedViewState.viewMode);
  const [mediaFilter, setMediaFilter] = useState<MediaFilter>(() => feedViewState.mediaFilter);
  useEffect(() => {
    feedViewState.viewMode = viewMode;
    feedViewState.mediaFilter = mediaFilter;
  }, [viewMode, mediaFilter]);
  useEffect(() => { onViewModeChange?.(viewMode); }, [viewMode, onViewModeChange]);

  // The applied range is the source of truth for which segment is lit: applying
  // one switches the feed into range mode, clearing it drops back to Today.
  // Functional so that clearing the range *via* the All button stays on All
  // (previously this effect stomped it back to Today), and so a remount keeps
  // whatever mode was restored.
  useEffect(() => {
    setViewMode((m) => (range ? "range" : m === "range" ? "today" : m));
  }, [range]);

  // Today / All are mutually exclusive with a range — picking either clears it.
  const selectMode = (mode: "today" | "all" | "starred") => {
    haptics.tap();
    setViewMode(mode);
    if (range) onRangeClear?.();
  };

  // Progressive rendering — cap how many cards are in the DOM at once.
  // Without this, users with long histories mount 800+ cards on every feed load,
  // which destroys iPhone Safari first-paint time and scroll performance.
  const [visibleCount, setVisibleCount] = useState(() => feedViewState.visibleCount ?? INITIAL_VISIBLE);
  useEffect(() => { feedViewState.visibleCount = visibleCount; }, [visibleCount]);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  // Pull-to-refresh: native non-passive listener + direct DOM writes.
  //
  // React 19's synthetic touch events attach as passive listeners, so
  // `e.preventDefault()` is silently ignored — meaning iOS rubber-bands the
  // whole page and our custom pull fights the native scroll. The fix is to
  // attach the touchmove listener ourselves with `{ passive: false }`, then
  // drive the spacer height via `.style.height` on refs instead of setState.
  // Zero re-renders during the drag.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const indicatorRef = useRef<HTMLDivElement | null>(null);
  const iconRef = useRef<SVGSVGElement | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const refreshingRef = useRef(false);

  const onRefreshRef = useRef(onRefresh);
  useEffect(() => { onRefreshRef.current = onRefresh; }, [onRefresh]);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;

    let startY = 0;
    let lastDampened = 0;
    let pulling = false;
    let crossed = false;

    const writeIndicator = (y: number) => {
      const indicator = indicatorRef.current;
      const icon = iconRef.current;
      // progress hits 1.0 exactly at the trigger threshold.
      const progress = Math.min(y / PULL_THRESHOLD, 1);
      // Snap the icon slightly larger once the user crosses the trigger — it's
      // the visual counterpart to the haptic tap: "let go now and it refreshes".
      const armed = progress >= 1;
      const scale = armed ? 1.15 : 0.6 + progress * 0.55;
      // Rotate up to ~200° by threshold (feels lively without spinning twice)
      // and then hold steady so the armed state is obviously settled.
      const rot = armed ? 200 : progress * 200;
      if (indicator) {
        indicator.style.height = `${y}px`;
        indicator.style.transition = pulling
          ? "none"
          : `height 0.42s ${RELEASE_EASE}`;
      }
      if (icon) {
        icon.style.opacity = String(Math.min(progress * 1.2, 1));
        icon.style.transform = `rotate(${rot}deg) scale(${scale})`;
        icon.style.transition = pulling
          ? "transform 0.12s ease-out"
          : `transform 0.42s ${RELEASE_EASE}, opacity 0.2s ease`;
      }
    };

    const onStart = (e: TouchEvent) => {
      if (refreshingRef.current) return;
      const scrollTop = window.scrollY || document.documentElement.scrollTop;
      if (scrollTop > 5) return;
      startY = e.touches[0].clientY;
      pulling = true;
      crossed = false;
      lastDampened = 0;
    };

    const onMove = (e: TouchEvent) => {
      if (!pulling || refreshingRef.current) return;
      const dy = e.touches[0].clientY - startY;
      if (dy <= 0) {
        // User is scrolling up — abandon the pull and let native handle it.
        pulling = false;
        writeIndicator(0);
        return;
      }
      // We own this gesture: block the native rubber-band so the page doesn't
      // drift while we animate the indicator.
      if (e.cancelable) e.preventDefault();
      const dampened = dy < PULL_THRESHOLD ? dy : PULL_THRESHOLD + (dy - PULL_THRESHOLD) * 0.3;
      lastDampened = dampened;
      if (!crossed && dampened >= PULL_THRESHOLD) {
        crossed = true;
        haptics.tap();
      } else if (crossed && dampened < PULL_THRESHOLD) {
        crossed = false;
      }
      writeIndicator(dampened);
    };

    const onEnd = async () => {
      if (!pulling) return;
      pulling = false;
      const shouldRefresh = lastDampened >= PULL_THRESHOLD;
      crossed = false;
      if (shouldRefresh && onRefreshRef.current) {
        refreshingRef.current = true;
        setRefreshing(true);
        writeIndicator(PULL_THRESHOLD);
        try {
          await onRefreshRef.current();
        } finally {
          refreshingRef.current = false;
          setRefreshing(false);
          writeIndicator(0);
        }
      } else {
        writeIndicator(0);
      }
    };

    // `passive: false` is the critical bit — without it preventDefault is ignored.
    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd, { passive: true });
    el.addEventListener("touchcancel", onEnd, { passive: true });
    return () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onEnd);
    };
  }, []);

  const todayKey = getTodayKey();

  const filteredIdeas = useMemo(() => {
    // In range mode the server already returned exactly the window, so only the
    // media filter applies on top.
    let base = viewMode === "today"
      ? ideas.filter((i) => i.timestamp.startsWith(todayKey))
      : viewMode === "starred"
        ? (starredIdeas ?? ideas.filter((i) => i.starred))
        : ideas;
    if (mediaFilter !== "all") {
      base = base.filter((i) => i.media_type === mediaFilter);
    }
    return base;
  }, [ideas, viewMode, mediaFilter, todayKey, starredIdeas]);

  // Reset visible window whenever the filter set changes so the user lands at the top
  // with a fresh page — otherwise they'd get a stale count against a different list.
  // Skipped on mount so a restored count (back from an idea) isn't thrown away.
  const filtersMountedRef = useRef(false);
  useEffect(() => {
    if (!filtersMountedRef.current) {
      filtersMountedRef.current = true;
      return;
    }
    setVisibleCount(INITIAL_VISIBLE);
  }, [viewMode, mediaFilter, range?.from, range?.to]);

  // Scroll restoration. The offset is captured when a card is tapped (click
  // capture on the root, below) — not on unmount, because by then the detail
  // page may already be in the DOM and the browser has clamped scrollY.
  // Restored before paint once the cards exist, then once more next frame in
  // case the router applies its own scroll after commit.
  const hasCards = !isLoading && ideas.length > 0;
  useLayoutEffect(() => {
    const y = feedViewState.scrollY;
    if (y == null || !hasCards) return;
    feedViewState.scrollY = null;
    window.scrollTo(0, y);
    const raf = requestAnimationFrame(() => window.scrollTo(0, y));
    return () => cancelAnimationFrame(raf);
  }, [hasCards]);
  const rememberScroll = (e: React.MouseEvent) => {
    // Only taps that open an idea — not filter buttons or links inside a card.
    if ((e.target as Element).closest('a[href^="/ideas/"]')) {
      feedViewState.scrollY = window.scrollY;
    }
  };

  const visibleIdeas = useMemo(
    () => filteredIdeas.slice(0, visibleCount),
    [filteredIdeas, visibleCount]
  );
  // hasMore is true if either: (a) we have in-memory ideas not yet rendered to the DOM, or
  // (b) the server has older pages we haven't fetched yet.
  // Starred is one list, newest star first: own notes (by starred_at, or when
  // written for stars older than that column) mixed with saved feed posts.
  // No date headers, since the order is by star time, not note time.
  const starredList = useMemo(() => {
    if (viewMode !== "starred") return null;
    const items: StarredItem[] = [
      ...filteredIdeas.map((idea) => ({ key: `idea-${idea.id}`, at: idea.starred_at ?? idea.timestamp, idea })),
      ...(starredExtras ?? []),
    ];
    return items.sort((a, b) => b.at.localeCompare(a.at));
  }, [viewMode, filteredIdeas, starredExtras]);
  const listLength = starredList ? starredList.length : filteredIdeas.length;
  const hasMoreInMemory = listLength > visibleCount;
  // Today view only needs the server's older pages while the oldest loaded idea
  // is still from today. Without this the sentinel stayed visible under today's
  // short list and paged through the user's entire history in the background.
  const oldestLoaded = ideas[ideas.length - 1];
  const serverCanHelp =
    !!serverHasMore && viewMode !== "starred" &&
    (viewMode !== "today" || (!!oldestLoaded && oldestLoaded.timestamp.startsWith(todayKey)));
  const hasMore = hasMoreInMemory || serverCanHelp;

  // IntersectionObserver sentinel — either bumps the in-DOM window, or fetches the next
  // server page once the window has caught up. rootMargin "600px" starts loading before
  // the sentinel is actually visible so the user never sees a gap.
  useEffect(() => {
    if (!hasMore) return;
    const el = sentinelRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return;
        if (hasMoreInMemory) {
          // A transition lets React build the new cards in small slices between
          // frames instead of freezing the scroll while it makes them all.
          startTransition(() => setVisibleCount((c) => c + PAGE_SIZE));
        } else if (onLoadMore) {
          void onLoadMore();
        }
      },
      { rootMargin: "900px 0px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, hasMoreInMemory, visibleIdeas.length, onLoadMore]);

  const grouped = useMemo(() => {
    const groups: { date: string; label: string; ideas: Idea[] }[] = [];
    let currentDate = "";
    for (const idea of visibleIdeas) {
      const dateKey = idea.timestamp.split(" ")[0];
      if (dateKey !== currentDate) {
        currentDate = dateKey;
        groups.push({ date: dateKey, label: formatDate(idea.timestamp), ideas: [] });
      }
      groups[groups.length - 1].ideas.push(idea);
    }
    return groups;
  }, [visibleIdeas]);

  const todayCount = useMemo(
    () => ideas.filter((i) => i.timestamp.startsWith(todayKey)).length,
    [ideas, todayKey]
  );

  const emptyMessage =
    viewMode === "today"
      ? "Nothing captured today yet. Tap + to add one."
      : viewMode === "starred"
        ? "No starred ideas yet. Tap the star on any idea to keep it here."
      : viewMode === "range" && range
        ? `No ideas in ${formatRange(range)}.`
        : "No ideas yet. Tap + to add one!";

  // Skeleton renders inside the same ref'd root so the pull-to-refresh native
  // listener (attached in useEffect on mount) always has an element to bind to.
  // Previously the skeleton branch returned its own div without the ref, so on
  // initial load the listener never attached until the user left and returned
  // to the tab.
  if (isLoading) {
    return (
      <div ref={rootRef} style={{ touchAction: "pan-y" }}>
        <div className="space-y-3 pt-2">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-24 w-full rounded-xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div ref={rootRef} style={{ touchAction: "pan-y" }} onClickCapture={rememberScroll}>
      {/* Pull-to-refresh indicator — height + rotation driven via refs from the
          native touch listener, so dragging doesn't re-render the whole feed. */}
      <div
        ref={indicatorRef}
        className="flex items-center justify-center overflow-hidden"
        style={{ height: 0 }}
      >
        <RefreshCw
          ref={iconRef}
          size={22}
          style={{
            color: "var(--foreground)",
            opacity: 0,
            willChange: "transform, opacity",
            // While refreshing, ptr-spin keyframes keep scale(1.15) so the icon
            // doesn't shrink mid-animation.
            animation: refreshing ? "ptr-spin 0.8s linear infinite" : "none",
          }}
        />
      </div>

      <Flashback ideas={ideas} />

      {/* Row 1: Today / All toggle */}
      <div
        className="tt-well flex rounded-xl p-0.5 mb-2"
        style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
      >
        <button
          onClick={() => selectMode("today")}
          className={`flex-1 py-2 rounded-lg text-xs font-semibold ${viewMode === "today" ? "tt-thumb" : ""}`}
          style={{
            backgroundColor: viewMode === "today" ? "var(--foreground)" : "transparent",
            color: viewMode === "today" ? "var(--background)" : "var(--muted-foreground)",
          }}
        >
          Today{todayCount > 0 && <span className="ml-1 opacity-50">{todayCount}</span>}
        </button>
        <button
          onClick={() => selectMode("all")}
          className={`flex-1 py-2 rounded-lg text-xs font-semibold ${viewMode === "all" ? "tt-thumb" : ""}`}
          style={{
            backgroundColor: viewMode === "all" ? "var(--foreground)" : "transparent",
            color: viewMode === "all" ? "var(--background)" : "var(--muted-foreground)",
          }}
        >
          All
        </button>
        <button
          onClick={() => selectMode("starred")}
          aria-label="Starred"
          aria-pressed={viewMode === "starred"}
          className={`py-2 px-3 rounded-lg text-xs font-semibold whitespace-nowrap ${viewMode === "starred" ? "tt-thumb" : ""}`}
          style={{
            flex: viewMode === "starred" ? "1 1 0%" : "0 0 auto",
            backgroundColor: viewMode === "starred" ? "var(--foreground)" : "transparent",
            color: viewMode === "starred" ? "var(--background)" : "var(--muted-foreground)",
          }}
        >
          <span className="inline-flex items-center gap-1.5">
            <Star size={13} fill={viewMode === "starred" ? "currentColor" : "none"} />
            {viewMode === "starred" && "Starred"}
          </span>
        </button>
        {/* Range segment — collapses to just the icon when no range is applied so
            Today/All keep their width; expands to show the span once one is. */}
        <button
          onClick={() => {
            haptics.tap();
            onRangePickerOpen?.();
          }}
          aria-label="Pick a date range"
          className={`py-2 px-3 rounded-lg text-xs font-semibold whitespace-nowrap ${viewMode === "range" ? "tt-thumb" : ""}`}
          style={{
            flex: range ? "1 1 0%" : "0 0 auto",
            backgroundColor: viewMode === "range" ? "var(--foreground)" : "transparent",
            color: viewMode === "range" ? "var(--background)" : "var(--muted-foreground)",
          }}
        >
          <span className="inline-flex items-center gap-1.5">
            <CalendarDays size={13} />
            {range && formatRange(range)}
          </span>
        </button>
      </div>

      {/* Row 2: Media type filters */}
      <div
        className="tt-well flex rounded-xl p-0.5 mb-3"
        style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
      >
        {MEDIA_FILTERS.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            onClick={() => {
              if (key !== mediaFilter) haptics.tap();
              setMediaFilter(key);
            }}
            aria-pressed={mediaFilter === key}
            className={`flex-1 flex flex-col items-center gap-1 py-2 rounded-lg transition-colors duration-150 ${mediaFilter === key ? "tt-thumb" : ""}`}
            style={{
              backgroundColor: mediaFilter === key ? "var(--foreground)" : "transparent",
              color: mediaFilter === key ? "var(--background)" : "var(--muted-foreground)",
            }}
          >
            <Icon size={14} strokeWidth={2} />
            <span className="text-[9px] font-semibold leading-none">{label}</span>
          </button>
        ))}
      </div>

      {listLength === 0 ? (
        <div className="flex flex-col items-center text-center py-16 gap-3" style={{ color: "var(--muted-foreground)" }}>
          <div className="w-12 h-12 rounded-2xl flex items-center justify-center"
            style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}>
            <Sparkles size={20} />
          </div>
          <p className="text-sm">{emptyMessage}</p>
          {mediaFilter !== "all" && (
            <button
              onClick={() => setMediaFilter("all")}
              className="inline-flex items-center gap-1 text-xs font-medium px-3 py-1.5 rounded-full"
              style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)", color: "var(--foreground)" }}
            >
              <X size={12} /> Clear filter
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-1">
          {starredList ? (
            <div className="space-y-2">
              {starredList.slice(0, visibleCount).map((item) =>
                "idea" in item ? (
                  <IdeaCard key={item.key} idea={item.idea} onStar={onStarredStar ?? onStar} />
                ) : (
                  <div key={item.key}>{item.node}</div>
                ),
              )}
            </div>
          ) : grouped.map((group, gi) => (
            <div key={group.date}>
              {viewMode !== "today" && (
                <div
                  className={`flex items-center gap-3 ${gi > 0 ? "mt-6" : "mt-1"} mb-3`}
                >
                  <span
                    className="text-[11px] font-bold uppercase tracking-widest whitespace-nowrap"
                    style={{ color: "var(--muted-foreground)" }}
                  >
                    {group.label}
                  </span>
                  <div className="flex-1 h-px" style={{ backgroundColor: "var(--border)" }} />
                  <span
                    className="text-[10px] font-medium flex-shrink-0"
                    style={{ color: "var(--muted-foreground)", opacity: 0.5 }}
                  >
                    {group.ideas.length} {group.ideas.length === 1 ? "idea" : "ideas"}
                  </span>
                </div>
              )}
              <div className="space-y-2">
                {group.ideas.map((idea) => (
                  <IdeaCard
                    key={idea.id}
                    idea={idea}
                    onStar={viewMode === "starred" ? (onStarredStar ?? onStar) : onStar}
                  />
                ))}
              </div>
            </div>
          ))}
          {hasMore && (
            <div
              ref={sentinelRef}
              className="py-6 text-center text-xs"
              style={{ color: "var(--muted-foreground)" }}
            >
              Loading more…
            </div>
          )}
        </div>
      )}

      <style jsx global>{`
        @keyframes ptr-spin {
          from { transform: rotate(0deg) scale(1.15); }
          to   { transform: rotate(360deg) scale(1.15); }
        }
        @keyframes spin {
          from { transform: rotate(0deg); }
          to   { transform: rotate(360deg); }
        }
      `}</style>
    </div>
  );
}
