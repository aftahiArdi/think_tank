"use client";

import { Link2 } from "lucide-react";
import { haptics } from "@/lib/haptics";

/** Search filter: only notes that contain a link. Sits at the start of the tag
 *  row and works with words and a tag at the same time. */
export function LinksChip({ active, onChange }: { active: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      onClick={() => { haptics.tap(); onChange(!active); }}
      aria-pressed={active}
      className="tt-chip min-h-10 px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap flex-shrink-0 flex items-center gap-1.5 active:opacity-70 transition-opacity"
      style={{
        backgroundColor: active ? "var(--foreground)" : "var(--card)",
        color: active ? "var(--background)" : "var(--muted-foreground)",
        border: active ? "1px solid var(--foreground)" : "1px solid var(--border)",
      }}
    >
      <Link2 size={13} strokeWidth={2.25} aria-hidden />
      Links
    </button>
  );
}
