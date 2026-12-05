"use client";

// The reflection prompt above the capture box. Collapsed it is one quiet line
// with today's prompt; tapping it makes it the question this note answers.
// It never blocks writing: ignore it and the note saves exactly as before.

import { useState } from "react";
import { Dices, X, MessageCircleQuestion, Lightbulb } from "lucide-react";
import { randomPrompt, findPrompt, type ReflectionPrompt } from "@/lib/prompts";
import { haptics } from "@/lib/haptics";

const HIDE_KEY = "tt-prompt-hidden";

const KIND = {
  question: { icon: MessageCircleQuestion, label: null },
  thought: { icon: Lightbulb, label: "Something to think about" },

} as const;

function hiddenToday(): boolean {
  try {
    return localStorage.getItem(HIDE_KEY) === new Date().toLocaleDateString("en-CA");
  } catch {
    return false;
  }
}

export function PromptCard({
  prompt,
  onUse,
}: {
  /** The prompt in use for this note, or null when none is chosen yet. */
  prompt: string | null;
  onUse: (text: string | null) => void;
}) {
  const [suggestion, setSuggestion] = useState<ReflectionPrompt>(() => randomPrompt());
  const [hidden, setHidden] = useState(hiddenToday);

  const reroll = () => {
    haptics.tap();
    const next = randomPrompt(prompt ? findPrompt(prompt)?.id : suggestion.id);
    setSuggestion(next);
    if (prompt) onUse(next.text);
  };

  if (prompt) {
    const meta = findPrompt(prompt);
    const kind = KIND[meta?.kind ?? "question"];
    return (
      <div
        className="tt-prompt rounded-xl px-3.5 py-3 animate-in fade-in-0 slide-in-from-top-1 duration-200"
        style={{
          backgroundColor: "color-mix(in oklab, var(--primary) 9%, var(--card))",
          border: "1px solid color-mix(in oklab, var(--primary) 25%, var(--border))",
        }}
      >
        {kind.label && (
          <p className="flex items-center gap-1.5 text-[10.5px] uppercase tracking-wider mb-1" style={{ color: "var(--primary)" }}>
            <kind.icon size={12} /> {kind.label}
          </p>
        )}
        <div className="flex items-start gap-2.5">
          <p className="flex-1 text-[15px] leading-snug font-medium" style={{ color: "var(--foreground)" }}>
            {prompt}
          </p>
          <div className="flex gap-1 -mr-1 -mt-0.5">
            <button onClick={reroll} aria-label="Different prompt"
              className="tap w-7 h-7 rounded-lg flex items-center justify-center active:scale-90 transition-transform">
              <Dices size={15} style={{ color: "var(--muted-foreground)" }} />
            </button>
            <button onClick={() => onUse(null)} aria-label="Write without a prompt"
              className="tap w-7 h-7 rounded-lg flex items-center justify-center active:scale-90 transition-transform">
              <X size={15} style={{ color: "var(--muted-foreground)" }} />
            </button>
          </div>
        </div>
        {meta && (
          <p className="text-[10.5px] mt-1.5" style={{ color: "var(--muted-foreground)" }}>
            {meta.method === "Something to think about" ? meta.source : `${meta.method} · ${meta.source}`}
          </p>
        )}
      </div>
    );
  }

  if (hidden) return null;
  const SuggestionIcon = KIND[suggestion.kind ?? "question"].icon;

  return (
    <div className="flex items-center gap-1">
      <button
        onClick={() => { haptics.tap(); onUse(suggestion.text); }}
        className="flex-1 min-w-0 flex items-center gap-2 text-left rounded-lg px-2.5 py-1.5 -mx-1 active:opacity-70"
        style={{ color: "var(--muted-foreground)" }}
      >
        <SuggestionIcon size={14} className="flex-shrink-0" style={{ color: "var(--primary)" }} />
        <span className="text-[12.5px] truncate">{suggestion.text}</span>
      </button>
      <button onClick={reroll} aria-label="Different prompt"
        className="tap w-7 h-7 flex-shrink-0 rounded-lg flex items-center justify-center active:scale-90 transition-transform">
        <Dices size={14} style={{ color: "var(--muted-foreground)" }} />
      </button>
      <button
        onClick={() => {
          try { localStorage.setItem(HIDE_KEY, new Date().toLocaleDateString("en-CA")); } catch {}
          setHidden(true);
        }}
        aria-label="Hide prompts for today"
        className="tap w-7 h-7 flex-shrink-0 rounded-lg flex items-center justify-center active:scale-90 transition-transform"
      >
        <X size={13} style={{ color: "var(--muted-foreground)", opacity: 0.6 }} />
      </button>
    </div>
  );
}
