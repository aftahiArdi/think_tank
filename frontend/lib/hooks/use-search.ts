import { useState, useEffect, useRef, useCallback } from "react";
import { searchIdeasText, fetchIdeas } from "@/lib/api";
import type { Idea } from "@/lib/types";

// Text results land fast enough to feel instant while typing.
const TEXT_DEBOUNCE_MS = 150;

export function useSearch() {
  const [query, setQuery] = useState("");
  const [tagId, setTagId] = useState<number | null>(null);
  const [matches, setMatches] = useState<Idea[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  // Monotonic request counters. Responses that resolve out of order are dropped
  // rather than overwriting results from a newer keystroke or tag tap.
  const textSeq = useRef(0);

  useEffect(() => {
    const q = query.trim();

    if (!q && tagId == null) {
      setMatches([]);
      setIsSearching(false);
      return;
    }

    setIsSearching(true);
    const seq = ++textSeq.current;
    // A tag tap is deliberate, unlike a keystroke, so browsing a tag runs with
    // no debounce. Typing still waits out the pause.
    const delay = q ? TEXT_DEBOUNCE_MS : 0;
    const timer = setTimeout(async () => {
      try {
        // With no query this is a browse, not a search: the feed endpoint gives
        // newest-first ordering and pagination, which bm25 ranking cannot.
        const { ideas } = q
          ? await searchIdeasText(q, 50, tagId)
          : await fetchIdeas(undefined, 50, null, tagId);
        if (seq === textSeq.current) setMatches(ideas);
      } catch {
        if (seq === textSeq.current) setMatches([]);
      } finally {
        if (seq === textSeq.current) setIsSearching(false);
      }
    }, delay);

    return () => clearTimeout(timer);
  }, [query, tagId]);

  const clear = useCallback(() => {
    setQuery("");
    setTagId(null);
  }, []);

  return {
    query,
    setQuery,
    tagId,
    setTagId,
    matches,
    isSearching,
    clear,
  };
}
