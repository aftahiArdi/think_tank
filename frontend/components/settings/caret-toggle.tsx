"use client";

import { useSyncExternalStore } from "react";
import { TextCursor } from "lucide-react";
import { CARET_EVENT, setThemedCaretEnabled, themedCaretEnabled } from "@/lib/caret-styles";

const subscribe = (change: () => void) => {
  window.addEventListener(CARET_EVENT, change);
  return () => window.removeEventListener(CARET_EVENT, change);
};

/** "Themed cursor": off brings back the plain cursor, smear and system pointers. */
export function CaretToggle() {
  const enabled = useSyncExternalStore(subscribe, themedCaretEnabled, () => true);
  const toggle = () => setThemedCaretEnabled(!enabled);

  return (
    <button
      onClick={toggle}
      role="switch"
      aria-checked={enabled}
      className="w-full flex items-center justify-between rounded-xl px-4 py-3"
      style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
    >
      <div className="flex items-center gap-3">
        <TextCursor size={20} style={{ color: "var(--foreground)" }} />
        <span className="text-sm text-left" style={{ color: "var(--foreground)" }}>
          Themed cursor
        </span>
      </div>
      <div
        className="w-11 h-6 rounded-full relative transition-colors shrink-0"
        style={{ backgroundColor: enabled ? "var(--primary)" : "var(--muted)" }}
      >
        <div
          className="w-5 h-5 rounded-full absolute top-0.5 transition-all"
          style={{
            backgroundColor: enabled ? "var(--primary-foreground)" : "var(--muted-foreground)",
            left: enabled ? "22px" : "2px",
          }}
        />
      </div>
    </button>
  );
}
