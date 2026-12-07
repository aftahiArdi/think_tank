"use client";

// WriteRoom-style writing for desktop: the whole window is the page. Type, then
// ⌘/Ctrl+Enter to save. Everything but the words fades while you're typing.

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "@/lib/hooks/use-location";
import { haptics } from "@/lib/haptics";
import { SmearCaret } from "./smear-caret";

const DRAFT_KEY = "tt-write-draft";
/** The chrome comes back after this long without a keystroke. */
const QUIET_MS = 2500;

/** A wide window driven by a mouse or trackpad. Phones and tablets never match. */
export const DESKTOP_QUERY = "(min-width: 768px) and (pointer: fine)";

function readDraft(): string {
  try {
    return localStorage.getItem(DRAFT_KEY) || "";
  } catch {
    return "";
  }
}

interface WriteRoomProps {
  onClose: () => void;
  onSave: (content: string, location: { latitude: number; longitude: number } | null) => void;
}

/** Mounted only while open, so it starts from the saved draft every time. */
export function WriteRoom({ onClose, onSave }: WriteRoomProps) {
  const [text, setText] = useState(readDraft);
  const [typing, setTyping] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const quiet = useRef<ReturnType<typeof setTimeout>>(undefined);
  const { prime, getLatest } = useLocation();
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;

  const change = (value: string) => {
    setText(value);
    try {
      if (value) localStorage.setItem(DRAFT_KEY, value);
      else localStorage.removeItem(DRAFT_KEY);
    } catch {
      /* storage unavailable: the draft just isn't crash-safe */
    }
    setTyping(true);
    clearTimeout(quiet.current);
    quiet.current = setTimeout(() => setTyping(false), QUIET_MS);
  };

  const save = useCallback(() => {
    const value = ref.current?.value ?? "";
    if (!value.trim()) return;
    haptics.success();
    const fix = getLatest();
    onSave(value, fix ? { latitude: fix.latitude, longitude: fix.longitude } : null);
    try {
      localStorage.removeItem(DRAFT_KEY);
    } catch {
      /* storage unavailable */
    }
    onClose();
  }, [getLatest, onSave, onClose]);

  useEffect(() => {
    void prime();
    const el = ref.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = overflow;
      clearTimeout(quiet.current);
    };
  }, [prime]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        if (!e.repeat) save();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, save]);

  const chrome = { opacity: typing ? 0 : 1, transition: "opacity 0.6s ease" };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Write"
      className="fixed inset-0 z-[80] flex flex-col animate-in fade-in-0 duration-300"
      style={{ backgroundColor: "var(--background)" }}
      onMouseMove={() => typing && setTyping(false)}
    >
      <div className="flex-1 min-h-0 w-full max-w-[42rem] mx-auto px-6 pt-[16vh] flex">
        <div className="relative flex-1 flex">
          <textarea
            ref={ref}
            value={text}
            onChange={(e) => change(e.target.value)}
            aria-label="Your idea"
            placeholder="Just write."
            spellCheck
            className="tt-bare-input flex-1 w-full resize-none bg-transparent border-0 p-0 pb-[30vh] text-[21px] leading-[1.75]"
            style={{ color: "var(--foreground)", outline: "none", scrollbarWidth: "none" }}
          />
          <SmearCaret textareaRef={ref} />
        </div>
      </div>
      <div
        className="flex items-center justify-between gap-4 px-8 py-5 text-[12px]"
        style={{ color: "var(--muted-foreground)", ...chrome }}
      >
        <span className="tabular-nums">{words} {words === 1 ? "word" : "words"}</span>
        <div className="flex items-center gap-5">
          <button onClick={onClose} className="hover:underline underline-offset-4">
            Leave (Esc)
          </button>
          <button
            onClick={save}
            disabled={!words}
            className="rounded-lg px-4 py-2 font-semibold disabled:opacity-30"
            style={{ backgroundColor: "var(--foreground)", color: "var(--background)" }}
          >
            Save (⌘/Ctrl + Enter)
          </button>
        </div>
      </div>
    </div>
  );
}
