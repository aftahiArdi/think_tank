"use client";

import { useMemo } from "react";
import type { Idea, SearchResult } from "@/lib/types";
import { IdeaCard } from "@/components/ideas/idea-card";
import { Skeleton } from "@/components/ui/skeleton";

interface SearchResultsProps {
  query: string;
  matches: Idea[];
  related: SearchResult[];
  isSearching: boolean;
  isLoadingRelated: boolean;
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <p
      className="text-[11px] uppercase tracking-wider mb-2"
      style={{ color: "var(--muted-foreground)" }}
    >
      {children}
    </p>
  );
}

export function SearchResults({
  query,
  matches,
  related,
  isSearching,
  isLoadingRelated,
}: SearchResultsProps) {
  // Mirrors the backend's _fts_query tokenizer so what gets highlighted is what
  // actually got searched.
  const terms = useMemo(
    () =>
      query
        .split(/\s+/)
        .map((t) => t.replace(/[^\p{L}\p{N}_]/gu, ""))
        .filter(Boolean),
    [query]
  );

  if (!query.trim()) {
    return (
      <div className="text-center py-20" style={{ color: "var(--muted-foreground)" }}>
        Search your ideas
      </div>
    );
  }

  if (isSearching && matches.length === 0) {
    return (
      <div className="space-y-3">
        {Array.from({ length: 5 }).map((_, i) => (
          <Skeleton key={i} className="h-20 w-full rounded-xl" />
        ))}
      </div>
    );
  }

  const nothingAnywhere =
    matches.length === 0 && related.length === 0 && !isLoadingRelated;

  if (nothingAnywhere) {
    return (
      <div className="text-center py-20" style={{ color: "var(--muted-foreground)" }}>
        No ideas found.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {matches.length > 0 && (
        <div className="space-y-2">
          <SectionLabel>Matches · {matches.length}</SectionLabel>
          {matches.map((idea) => (
            <IdeaCard key={idea.id} idea={idea} highlight={terms} />
          ))}
        </div>
      )}

      {/* Rendered in its own section so semantic latency never shifts the
          matches above it. */}
      {(isLoadingRelated || related.length > 0) && (
        <div className="space-y-2">
          <SectionLabel>Related · by meaning</SectionLabel>
          {isLoadingRelated && related.length === 0 ? (
            <Skeleton className="h-20 w-full rounded-xl" />
          ) : (
            related.map((idea) => <IdeaCard key={idea.id} idea={idea} />)
          )}
        </div>
      )}
    </div>
  );
}
