import { useState, useCallback, useRef, useEffect } from "react";
import useSWR from "swr";
import { fetchIdeas, starIdea as apiStarIdea, type DateRange } from "@/lib/api";
import type { Idea } from "@/lib/types";
import { patchFeedIdea } from "@/lib/hooks/use-ideas";

const PAGE_SIZE = 50;

type FeedResponse = { ideas: Idea[]; next_before: string | null; total?: number };

/**
 * Feed data for an explicit date range.
 *
 * Deliberately separate from `useIdeas`:
 *  - it must NOT touch the `tt-feed-cache` localStorage entry, or a range view
 *    would poison the cold-open cache with a filtered slice of history;
 *  - its SWR key is per-range so switching ranges doesn't clobber the main feed's
 *    cache entry (and revisiting a range paints instantly from SWR's cache).
 *
 * Passing `null` disables the hook entirely — no key, no request.
 */
export function useIdeasRange(range: DateRange | null) {
  const key = range ? ["ideas-range", range.from, range.to] : null;

  const { data, error, isLoading, mutate } = useSWR<FeedResponse>(
    key,
    () => fetchIdeas(undefined, PAGE_SIZE, range),
  );

  // Older pages, same shape as useIdeas — kept outside SWR so optimistic
  // rewrites of page 1 don't discard the paginated tail.
  const [olderPages, setOlderPages] = useState<Idea[]>([]);
  const [olderCursor, setOlderCursor] = useState<string | null | undefined>(undefined);
  const loadingMoreRef = useRef(false);

  // A new range is a new list — drop the tail from the previous one.
  useEffect(() => {
    setOlderPages([]);
    setOlderCursor(undefined);
  }, [range?.from, range?.to]);

  const page1 = data?.ideas ?? [];
  const effectiveCursor = olderCursor === undefined ? data?.next_before ?? null : olderCursor;
  const hasMore = effectiveCursor !== null;

  const ideas: Idea[] = olderPages.length > 0 ? [...page1, ...olderPages] : page1;

  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current || !hasMore || !effectiveCursor || !range) return;
    loadingMoreRef.current = true;
    try {
      // The range is re-sent with the cursor so the backend keeps the window
      // clamped — a cursor alone could otherwise walk past `from`.
      const next = await fetchIdeas(effectiveCursor, PAGE_SIZE, range);
      setOlderPages((prev) => [...prev, ...next.ideas]);
      setOlderCursor(next.next_before);
    } catch {
      // Swallow — the sentinel retries on the next scroll if still visible.
    } finally {
      loadingMoreRef.current = false;
    }
  }, [hasMore, effectiveCursor, range]);

  const refresh = useCallback(async () => {
    setOlderPages([]);
    setOlderCursor(undefined);
    return mutate();
  }, [mutate]);

  // Functional updates keep this callback stable (memoized cards) and safe
  // against concurrent writes. Also patches the main feed so both views agree.
  const starIdea = useCallback(
    async (id: number, starred: boolean) => {
      const apply = (value: boolean) => {
        const patch = (list: Idea[]) => list.map((i) => (i.id === id ? { ...i, starred: value } : i));
        setOlderPages(patch);
        mutate((cur) => cur && { ...cur, ideas: patch(cur.ideas) }, { revalidate: false });
        patchFeedIdea(id, { starred: value });
      };
      apply(starred);
      try {
        await apiStarIdea(id, starred);
      } catch {
        apply(!starred);
      }
    },
    [mutate],
  );

  return {
    ideas,
    total: data?.total ?? ideas.length,
    isLoading: !!range && isLoading,
    error,
    mutate: refresh,
    starIdea,
    loadMore,
    hasMore,
  };
}
