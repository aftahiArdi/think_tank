import { enqueueReply } from "@/lib/capture-reply";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import useSWR, { mutate as globalMutate } from "swr";
import { useHydrated } from "@/lib/hooks/use-hydrated";
import { fetchIdea, fetchIdeas, deleteIdea, updateIdea, starIdea as apiStarIdea } from "@/lib/api";
import {
  enqueueCapture,
  getOutbox,
  getServerOutbox,
  onCaptureSynced,
  subscribeOutbox,
  type CaptureEntry,
} from "@/lib/outbox-store";
import { getCurrentUsername } from "@/lib/biometric";
import type { Idea, Tag } from "@/lib/types";
import { nowTimestamp } from "@/lib/utils/dates";
import { toast } from "sonner";

// Persist the feed to localStorage so cold opens paint from disk in <50ms instead
// of waiting on the network. Only the most recent slice is cached to stay well under
// the ~5 MB per-origin localStorage quota at 5000+ ideas.
const CACHE_LIMIT = 200;
const PAGE_SIZE = 50;
const FEED_KEY = "ideas";

type FeedResponse = { ideas: Idea[]; next_before: string | null; total?: number };

const cacheKey = () => {
  const user = getCurrentUsername() ?? "anon";
  return `tt-feed-cache:${user}`;
};

function readFeedCache(): FeedResponse | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const raw = localStorage.getItem(cacheKey());
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as FeedResponse;
    if (!parsed?.ideas) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

function writeFeedCache(data: FeedResponse): void {
  if (typeof window === "undefined") return;
  try {
    // Never persist optimistic rows (negative temp ids) — they'd resurrect as
    // ghosts on the next cold open if the write failed.
    const real = data.ideas.filter((i) => i.id > 0);
    const trimmed = real.slice(0, CACHE_LIMIT);
    // When trimming, the cursor has to point at the last *kept* row, otherwise
    // the next loadMore would skip everything between the slice and the old cursor.
    const nextBefore =
      real.length > CACHE_LIMIT ? trimmed[trimmed.length - 1].timestamp : data.next_before;
    localStorage.setItem(
      cacheKey(),
      JSON.stringify({ ideas: trimmed, next_before: nextBefore, total: data.total }),
    );
  } catch {
    // Quota exceeded or storage disabled — silently ignore; SWR still works fine.
  }
}

// Same ordering as the server: timestamp DESC, id DESC.
const isOlder = (a: Idea, b: Idea) =>
  a.timestamp < b.timestamp || (a.timestamp === b.timestamp && a.id < b.id);

/**
 * Stitch a freshly fetched first page onto the list already loaded.
 *
 * The whole feed (page 1 + every page loaded by scrolling) lives in one SWR
 * entry. A revalidation only re-fetches page 1, so we keep the loaded rows
 * that are strictly older than the fresh page's last row. That is gap-free and
 * duplicate-free: the loaded list is a contiguous prefix of history, so every
 * row older than the fresh page's tail is already in it.
 *
 * (The old design kept the tail in separate state with a cursor taken from the
 * *previous* page 1. Any page-1 refetch after a capture/star/upload shifted the
 * boundary — rows fell into the gap and vanished, or appeared twice.)
 */
function mergeFirstPage(fresh: FeedResponse, current: FeedResponse | undefined): FeedResponse {
  if (!current || fresh.next_before === null || fresh.ideas.length === 0) return fresh;
  const last = fresh.ideas[fresh.ideas.length - 1];
  const tail = current.ideas.filter((i) => i.id > 0 && isOlder(i, last));
  if (tail.length === 0) return fresh;
  return { ideas: [...fresh.ideas, ...tail], next_before: current.next_before, total: fresh.total };
}

// Module-level, not a ref: survives HomeClient remounts (e.g. back from an idea's
// detail page) so the in-memory SWR list keeps its scrolled tail. Only false on a
// true cold open, where the first fetch replaces the localStorage snapshot outright
// so stale cached rows can't linger past page 1.
let sessionLive = false;

const mapFeed = (fn: (ideas: Idea[]) => Idea[]) => (cur: FeedResponse | undefined) =>
  cur ? { ...cur, ideas: fn(cur.ideas) } : cur;

/** Patch one idea in the feed cache in place — no refetch. Usable outside the hook. */
export function patchFeedIdea(id: number, patch: Partial<Idea>) {
  return globalMutate<FeedResponse>(
    FEED_KEY,
    mapFeed((ideas) => ideas.map((i) => (i.id === id ? { ...i, ...patch } : i))),
    { revalidate: false },
  );
}

/** Drop one idea from the feed cache — no refetch. Usable outside the hook. */
export function removeFeedIdea(id: number) {
  return globalMutate<FeedResponse>(
    FEED_KEY,
    mapFeed((ideas) => ideas.filter((i) => i.id !== id)),
    { revalidate: false },
  );
}

/** A capture that is still in the offline outbox, shaped like a feed row. */
function outboxRow(entry: CaptureEntry, index: number): Idea {
  const p = entry.payload;
  return {
    id: -(index + 1), // negative: never collides with a server id, never persisted
    content: p.content,
    timestamp: p.capturedAt,
    media_type: "text",
    has_media: false,
    starred: false,
    owner_username: "",
    is_shared: false,
    category: null,
    tags: p.tags,
    media: [],
    latitude: p.location?.latitude ?? null,
    longitude: p.location?.longitude ?? null,
    location_name: null,
    parent_id: p.parentId ?? null,
    prompt: p.prompt ?? null,
    sync: entry.status === "rejected" ? "rejected" : "pending",
    sync_error: entry.error,
    client_id: entry.clientId,
  };
}

// The server confirmed a capture: put the saved row into the feed in the same
// tick the outbox drops its pending copy, then swap in the server's version
// (authoritative timestamp, and the place name once geocoding lands).
let syncedHooked = false;
function hookCaptureSynced() {
  if (syncedHooked) return;
  syncedHooked = true;
  onCaptureSynced((entry, ideaId) => {
    if (entry.payload.thread) return; // lives inside its idea, not the feed
    const saved: Idea = { ...outboxRow(entry, 0), id: ideaId, sync: undefined, sync_error: undefined };
    void globalMutate<FeedResponse>(
      FEED_KEY,
      (cur) =>
        cur && !cur.ideas.some((i) => i.id === ideaId)
          ? { ...cur, ideas: [saved, ...cur.ideas], total: cur.total != null ? cur.total + 1 : cur.total }
          : cur,
      { revalidate: false },
    );
    fetchIdea(ideaId)
      .then((real) => {
        void patchFeedIdea(ideaId, real);
        if (entry.payload.location && !real.location_name) {
          setTimeout(() => {
            fetchIdea(ideaId)
              .then((fresh) => patchFeedIdea(ideaId, { location_name: fresh.location_name }))
              .catch(() => {});
          }, 3500);
        }
      })
      .catch(() => {});
  });
}

export function useIdeas() {
  hookCaptureSynced();
  const outbox = useSyncExternalStore(subscribeOutbox, getOutbox, getServerOutbox);
  // Newest first, above everything the server has returned.
  const pendingRows = useMemo(
    () => outbox.filter((e) => !e.payload.thread).map((entry, i) => outboxRow(entry, i)).reverse(),
    [outbox],
  );

  // Read localStorage once per mount, not on every render (it's a JSON.parse of
  // up to 200 ideas), and only after hydration so the first render matches the
  // server's.
  const hydrated = useHydrated();
  const cached = useMemo(() => (hydrated ? readFeedCache() : undefined), [hydrated]);

  const dataRef = useRef<FeedResponse | undefined>(undefined);

  const { data, error, isLoading, mutate } = useSWR<FeedResponse>(
    FEED_KEY,
    async () => {
      const fresh = await fetchIdeas(undefined, PAGE_SIZE);
      const merged = sessionLive ? mergeFirstPage(fresh, dataRef.current) : fresh;
      sessionLive = true;
      return merged;
    },
    {
      fallbackData: cached,
      // Ideas also arrive from outside the app (iPhone Shortcut, Claude). Show them
      // without a reload: check when the app comes back to the front, and every
      // 30 s while it is open. Only page 1 is fetched; mergeFirstPage keeps the
      // scrolled tail, and outbox rows are separate, so this can't drop anything.
      revalidateOnFocus: true,
      refreshInterval: 30_000,
      refreshWhenHidden: false,
      refreshWhenOffline: false,
    },
  );
  dataRef.current = data;

  // Persist after commit rather than in onSuccess, so local mutations (captures,
  // stars, scroll-loaded pages) reach the cold-open cache too.
  useEffect(() => {
    if (data && sessionLive) writeFeedCache(data);
  }, [data]);

  const [loadingMore, setLoadingMore] = useState(false);
  const loadingMoreRef = useRef(false);

  const serverIdeas = data?.ideas;
  const ideas = useMemo(
    () => (pendingRows.length ? [...pendingRows, ...(serverIdeas ?? [])] : (serverIdeas ?? [])),
    [pendingRows, serverIdeas],
  );
  const hasMore = (data?.next_before ?? null) !== null;

  const loadMore = useCallback(async () => {
    const cursor = dataRef.current?.next_before;
    if (loadingMoreRef.current || !cursor) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const next = await fetchIdeas(cursor, PAGE_SIZE);
      sessionLive = true;
      await mutate(
        (cur) => {
          // A refresh landed mid-request and moved the cursor — drop this page.
          if (!cur || cur.next_before !== cursor) return cur;
          const seen = new Set(cur.ideas.map((i) => i.id));
          return {
            ...cur,
            ideas: [...cur.ideas, ...next.ideas.filter((i) => !seen.has(i.id))],
            next_before: next.next_before,
          };
        },
        { revalidate: false },
      );
    } catch {
      // Swallow — sentinel will retry on next scroll event if still visible.
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [mutate]);

  // Pull-to-refresh: replace the list with a fresh page 1 (drops the scrolled tail).
  const refresh = useCallback(async () => {
    const fresh = await fetchIdeas(undefined, PAGE_SIZE);
    sessionLive = true;
    return mutate(fresh, { revalidate: false });
  }, [mutate]);

  // All writes below use functional updates against the *current* cache, so two
  // quick captures (or a capture + star) can't overwrite each other's results.
  const addIdea = async (
    content: string,
    categoryId?: number,
    location?: { latitude: number; longitude: number } | null,
    tags: Tag[] = [],
    extras: { parentId?: number; prompt?: string } = {},
  ) => {
    // Written to the outbox (localStorage) before any network call, so the
    // thought is safe even with no signal. It shows in the feed immediately as a
    // pending row and is swapped for the saved one when the server confirms.
    const payload = {
      content,
      categoryId,
      tags,
      capturedAt: nowTimestamp(),
      ...(extras.parentId ? { parentId: extras.parentId } : {}),
      ...(extras.prompt ? { prompt: extras.prompt } : {}),
    };
    // Replies (from Rewind) look up their own location; other captures pass it in.
    if (extras.parentId && !location) enqueueReply(payload);
    else enqueueCapture({ ...payload, location: location ?? null });
  };

  const removeIdea = async (id: number) => {
    const snapshot = dataRef.current?.ideas.find((i) => i.id === id);
    removeFeedIdea(id);
    try {
      await deleteIdea(id);
    } catch {
      // Put it back — simplest correct thing is a refetch.
      if (snapshot) mutate();
    }
  };

  const patchIdea = async (id: number, dataIn: { content?: string; category_id?: number }) => {
    await updateIdea(id, dataIn);
    const fresh = await fetchIdea(id).catch(() => null);
    if (fresh) patchFeedIdea(id, fresh);
  };

  // Stable identity so memoized IdeaCards don't re-render on every feed change.
  const starIdea = useCallback(async (id: number, starred: boolean) => {
    patchFeedIdea(id, { starred });
    try {
      await apiStarIdea(id, starred);
    } catch {
      patchFeedIdea(id, { starred: !starred });
      toast.error("Failed to update star.");
    }
  }, []);

  return {
    ideas,
    total: (data?.total ?? serverIdeas?.length ?? 0) + pendingRows.length,
    isLoading,
    error,
    mutate: refresh,
    addIdea,
    removeIdea,
    patchIdea,
    starIdea,
    loadMore,
    hasMore,
    loadingMore,
  };
}
