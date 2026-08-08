"use client";

import { Search, X } from "lucide-react";

interface SearchBarProps {
  query: string;
  onQueryChange: (q: string) => void;
  onClear: () => void;
}

export function SearchBar({ query, onQueryChange, onClear }: SearchBarProps) {
  return (
    <div className="relative mb-4">
      <div
        className="flex items-center gap-2 rounded-lg px-3 py-2.5"
        style={{
          backgroundColor: "var(--card)",
          border: "1px solid var(--border)",
        }}
      >
        <Search size={16} style={{ color: "var(--muted-foreground)" }} />
        <input
          type="text"
          placeholder="Search ideas..."
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          className="flex-1 bg-transparent outline-none text-sm"
          style={{ color: "var(--foreground)" }}
        />
        {query.length > 0 && (
          <button
            onClick={onClear}
            aria-label="Clear search"
            className="p-1 -mr-1 rounded-md"
            style={{ color: "var(--muted-foreground)" }}
          >
            <X size={16} />
          </button>
        )}
      </div>
    </div>
  );
}
