import { useState, useEffect, useRef, useCallback } from "react";
import { searchIdeasText, searchIdeas, fetchIdeas } from "@/lib/api";
import type { Idea, SearchResult } from "@/lib/types";

// Text results land fast enough to feel instant while typing; the semantic call
// costs an Ollama round trip, so it waits for a real pause. The two run
// independently — semantic latency never delays the matches above it.
const TEXT_DEBOUNCE_MS = 150;
const SEMANTIC_DEBOUNCE_MS = 400;

export function useSearch() {
  const [query, setQuery] = useState("");
  const [tagId, setTagId] = useState<number | null>(null);
  const [matches, setMatches] = useState<Idea[]>([]);
  const [related, setRelated] = useState<SearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [isLoadingRelated, setIsLoadingRelated] = useState(false);

  // Monotonic request counters. Responses that resolve out of order are dropped
  // rather than overwriting results from a newer keystroke or tag tap.
  const textSeq = useRef(0);
  const semanticSeq = useRef(0);

  // Mirrors `matches` so the semantic effect can read the current exclude list
  // without depending on it — see the note in that effect.
  const matchesRef = useRef<Idea[]>([]);
  matchesRef.current = matches;

  useEffect(() => {
    const q = query.trim();

    if (!q && tagId == null) {
      setMatches([]);
      setRelated([]);
      setIsSearching(false);
      setIsLoadingRelated(false);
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

  useEffect(() => {
    const q = query.trim();
    // No query means nothing to be semantically related *to*, so the browse
    // case skips this request entirely.
    if (!q) {
      setRelated([]);
      setIsLoadingRelated(false);
      return;
    }

    setIsLoadingRelated(true);
    const seq = ++semanticSeq.current;
    const timer = setTimeout(async () => {
      try {
        // Exclude what text search already surfaced so the two sections never
        // show the same idea twice. Read through a ref rather than depending on
        // `matches`: an effect dependency would re-fire the semantic request
        // every time text results land, doubling Ollama calls per keystroke.
        const excludeIds = matchesRef.current.map((m) => m.id);
        const { results } = await searchIdeas(q, excludeIds, 10, tagId);
        if (seq === semanticSeq.current) setRelated(results);
      } catch {
        if (seq === semanticSeq.current) setRelated([]);
      } finally {
        if (seq === semanticSeq.current) setIsLoadingRelated(false);
      }
    }, SEMANTIC_DEBOUNCE_MS);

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
    related,
    isSearching,
    isLoadingRelated,
    clear,
  };
}
