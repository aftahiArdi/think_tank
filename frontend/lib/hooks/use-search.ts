import { useState, useEffect, useRef, useCallback } from "react";
import { searchIdeasText, searchIdeas } from "@/lib/api";
import type { Idea, SearchResult } from "@/lib/types";

// Text results land fast enough to feel instant while typing; the semantic call
// costs an Ollama round trip, so it waits for a real pause. The two run
// independently — semantic latency never delays the matches above it.
const TEXT_DEBOUNCE_MS = 150;
const SEMANTIC_DEBOUNCE_MS = 400;

export function useSearch() {
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Idea[]>([]);
  const [related, setRelated] = useState<SearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [isLoadingRelated, setIsLoadingRelated] = useState(false);

  // Monotonic request counters. Responses that resolve out of order are dropped
  // rather than overwriting results from a newer keystroke.
  const textSeq = useRef(0);
  const semanticSeq = useRef(0);

  // Mirrors `matches` so the semantic effect can read the current exclude list
  // without depending on it — see the note in that effect.
  const matchesRef = useRef<Idea[]>([]);
  matchesRef.current = matches;

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setMatches([]);
      setRelated([]);
      setIsSearching(false);
      setIsLoadingRelated(false);
      return;
    }

    setIsSearching(true);
    const seq = ++textSeq.current;
    const timer = setTimeout(async () => {
      try {
        const { ideas } = await searchIdeasText(q);
        if (seq === textSeq.current) setMatches(ideas);
      } catch {
        if (seq === textSeq.current) setMatches([]);
      } finally {
        if (seq === textSeq.current) setIsSearching(false);
      }
    }, TEXT_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    const q = query.trim();
    if (!q) return;

    setIsLoadingRelated(true);
    const seq = ++semanticSeq.current;
    const timer = setTimeout(async () => {
      try {
        // Exclude what text search already surfaced so the two sections never
        // show the same idea twice. Read through a ref rather than depending on
        // `matches`: an effect dependency would re-fire the semantic request
        // every time text results land, doubling Ollama calls per keystroke.
        const excludeIds = matchesRef.current.map((m) => m.id);
        const { results } = await searchIdeas(q, excludeIds);
        if (seq === semanticSeq.current) setRelated(results);
      } catch {
        if (seq === semanticSeq.current) setRelated([]);
      } finally {
        if (seq === semanticSeq.current) setIsLoadingRelated(false);
      }
    }, SEMANTIC_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [query]);

  const clear = useCallback(() => setQuery(""), []);

  return { query, setQuery, matches, related, isSearching, isLoadingRelated, clear };
}
