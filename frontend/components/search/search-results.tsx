"use client";

import { useMemo } from "react";
import type { Idea } from "@/lib/types";
import { IdeaCard } from "@/components/ideas/idea-card";
import { Skeleton } from "@/components/ui/skeleton";

interface SearchResultsProps {
  query: string;
  tagId: number | null;
  linksOnly?: boolean;
  matches: Idea[];
  isSearching: boolean;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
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
  tagId,
  linksOnly = false,
  matches,
  isSearching,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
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

  // A tag with an empty search box is a browse, not a search — different
  // section label and different empty copy.
  const browsing = !query.trim() && (tagId != null || linksOnly);
  const label = !browsing ? "Matches" : tagId != null ? (linksOnly ? "Tagged, with links" : "Tagged") : "With links";

  if (!query.trim() && tagId == null && !linksOnly) {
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

  if (matches.length === 0) {
    return (
      <div className="text-center py-20" style={{ color: "var(--muted-foreground)" }}>
        {!browsing ? "No ideas found." : linksOnly ? "No notes with links yet." : "Nothing tagged yet."}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {matches.length > 0 && (
        <div className="space-y-2">
          <SectionLabel>
            {label} · {matches.length}{hasMore ? "+" : ""}
          </SectionLabel>
          {matches.map((idea) => (
            <IdeaCard key={idea.id} idea={idea} highlight={terms} />
          ))}
          {hasMore && onLoadMore && (
            <button type="button" onClick={onLoadMore} disabled={loadingMore}
              className="tap w-full mt-2 py-3 rounded-xl text-sm font-medium disabled:opacity-60"
              style={{ backgroundColor: "var(--card)", color: "var(--muted-foreground)", border: "1px solid var(--border)" }}>
              {loadingMore ? "Loading…" : "Show more"}
            </button>
          )}
        </div>
      )}

    </div>
  );
}
