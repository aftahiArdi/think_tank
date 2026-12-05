import { useState, useEffect, useRef, useCallback } from "react";
import { searchIdeasText, fetchIdeas } from "@/lib/api";
import type { Idea } from "@/lib/types";
import { feedViewState } from "@/lib/feed-view-state";

// Text results land fast enough to feel instant while typing.
const TEXT_DEBOUNCE_MS = 150;
const PAGE = 50;

export function useSearch() {
  // Starts from what was last searched, so coming back from a note keeps it.
  const [query, setQuery] = useState(() => feedViewState.search.query);
  const [tagId, setTagId] = useState<number | null>(() => feedViewState.search.tagId);
  // Links filter: only notes that contain a link (same rule as the underlined
  // links on cards). Combines with words and a tag.
  const [linksOnly, setLinksOnly] = useState(() => feedViewState.search.linksOnly);
  const [matches, setMatches] = useState<Idea[]>(() => feedViewState.search.matches);
  const [isSearching, setIsSearching] = useState(false);
  // Browsing (empty search box) pages newest-first; ranked text results don't.
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  // Monotonic request counters. Responses that resolve out of order are dropped
  // rather than overwriting results from a newer keystroke or tag tap.
  const textSeq = useRef(0);

  useEffect(() => {
    feedViewState.search = { query, tagId, linksOnly, matches };
  }, [query, tagId, linksOnly, matches]);

  useEffect(() => {
    const q = query.trim();

    if (!q && tagId == null && !linksOnly) {
      setMatches([]);
      setHasMore(false);
      setIsSearching(false);
      return;
    }

    setIsSearching(true);
    const seq = ++textSeq.current;
    // A tag or Links tap is deliberate, unlike a keystroke, so browsing runs
    // with no debounce. Typing still waits out the pause.
    const delay = q ? TEXT_DEBOUNCE_MS : 0;
    const timer = setTimeout(async () => {
      try {
        // With no query this is a browse, not a search: the feed endpoint gives
        // newest-first ordering and pagination, which bm25 ranking cannot.
        const { ideas } = q
          ? await searchIdeasText(q, PAGE, tagId, linksOnly)
          : await fetchIdeas(undefined, PAGE, null, tagId, linksOnly);
        if (seq === textSeq.current) {
          setMatches(ideas);
          setHasMore(!q && ideas.length === PAGE);
        }
      } catch {
        if (seq === textSeq.current) {
          setMatches([]);
          setHasMore(false);
        }
      } finally {
        if (seq === textSeq.current) setIsSearching(false);
      }
    }, delay);

    return () => clearTimeout(timer);
  }, [query, tagId, linksOnly]);

  /** Next page of a browse (empty search box), older than what's shown. */
  const loadMore = useCallback(async () => {
    if (!hasMore || loadingMore || query.trim()) return;
    const last = matches[matches.length - 1];
    if (!last) return;
    const seq = textSeq.current;
    setLoadingMore(true);
    try {
      const { ideas } = await fetchIdeas(last.timestamp, PAGE, null, tagId, linksOnly);
      if (seq !== textSeq.current) return; // the filter changed meanwhile
      setMatches((cur) => {
        const seen = new Set(cur.map((i) => i.id));
        return [...cur, ...ideas.filter((i) => !seen.has(i.id))];
      });
      setHasMore(ideas.length === PAGE);
    } catch {
      // Keep what's shown; the button stays so it can be tried again.
    } finally {
      setLoadingMore(false);
    }
  }, [hasMore, loadingMore, query, matches, tagId, linksOnly]);

  const clear = useCallback(() => {
    setQuery("");
    setTagId(null);
    setLinksOnly(false);
  }, []);

  return {
    query,
    setQuery,
    tagId,
    setTagId,
    linksOnly,
    setLinksOnly,
    matches,
    isSearching,
    hasMore,
    loadingMore,
    loadMore,
    clear,
  };
}
