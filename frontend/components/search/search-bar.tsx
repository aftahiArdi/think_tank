"use client";

import { useEffect, useRef } from "react";
import { Search, X } from "lucide-react";

interface SearchBarProps {
  query: string;
  onQueryChange: (q: string) => void;
  onClear: () => void;
}

export function SearchBar({ query, onQueryChange, onClear }: SearchBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  // Opening the Search tab puts the cursor in the box straight away on desktop.
  // Skipped on touch so the keyboard doesn't cover results you meant to browse.
  useEffect(() => {
    if (window.matchMedia("(pointer: fine)").matches) inputRef.current?.focus();
  }, []);

  return (
    <div className="relative mb-4">
      <div
        className="flex items-center gap-2 rounded-xl px-3 py-2.5 transition-[border-color,box-shadow] duration-150 focus-within:shadow-[0_0_0_3px_color-mix(in_oklab,var(--foreground)_8%,transparent)]"
        style={{
          backgroundColor: "var(--card)",
          border: "1px solid var(--border)",
        }}
      >
        <Search size={16} style={{ color: "var(--muted-foreground)" }} />
        <input
          ref={inputRef}
          type="search"
          enterKeyHint="search"
          placeholder="Search ideas..."
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && query) {
              e.preventDefault();
              onClear();
            }
          }}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          className="flex-1 min-w-0 h-11 -my-2.5 bg-transparent outline-none text-sm [&::-webkit-search-cancel-button]:hidden"
          style={{ color: "var(--foreground)" }}
        />
        {query.length > 0 ? (
          <button
            onClick={() => {
              onClear();
              inputRef.current?.focus();
            }}
            aria-label="Clear search"
            className="tap p-1 -mr-1 rounded-md"
            style={{ color: "var(--muted-foreground)" }}
          >
            <X size={16} />
          </button>
        ) : (
          <kbd className="hidden [@media(pointer:fine)]:inline text-[10px] px-1.5 py-0.5 rounded"
            style={{ color: "var(--muted-foreground)", border: "1px solid var(--border)" }}>/</kbd>
        )}
      </div>
    </div>
  );
}
