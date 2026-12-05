"use client";

import { useState } from "react";
import { Check } from "lucide-react";
import { useTheme } from "@/components/theme/theme-provider";
import { THEMES, type ThemeInfo } from "@/lib/themes";
import { haptics } from "@/lib/haptics";

const FILTERS = ["All", "Dark", "Light", "Minimal", "Retro", "Games", "Code", "Art"] as const;
type Filter = (typeof FILTERS)[number];

const matches = (t: ThemeInfo, f: Filter) =>
  f === "All" || (f === "Dark" ? !t.light : f === "Light" ? !!t.light : t.group === f);

/** A tiny picture of the app in that theme's colours. */
function Mini({ t }: { t: ThemeInfo }) {
  return (
    <span aria-hidden className="block w-full aspect-[4/5] rounded-lg overflow-hidden relative"
      style={{ backgroundColor: t.bg, backgroundImage: t.art ? `url("${t.art}")` : undefined, backgroundSize: "cover", backgroundPosition: "center" }}>
      <span className="absolute left-2 top-2 h-1.5 w-2/5 rounded-full" style={{ backgroundColor: t.accent }} />
      {[22, 46].map((top) => (
        <span key={top} className="absolute left-2 right-2 h-[20%] rounded-md" style={{ top: `${top}%`, backgroundColor: t.card, boxShadow: "inset 0 0 0 1px rgba(127,127,127,0.28)" }}>
          <span className="absolute left-1.5 top-1.5 h-1 w-3/5 rounded-full opacity-70" style={{ backgroundColor: t.light ? "#222" : "#eee" }} />
        </span>
      ))}
      <span className="absolute left-2 right-8 bottom-2 h-3.5 rounded-md" style={{ backgroundColor: t.card, boxShadow: "inset 0 0 0 1px rgba(127,127,127,0.3)" }} />
      <span className="absolute right-2 bottom-2 h-3.5 w-3.5 rounded-md" style={{ backgroundColor: t.accent }} />
    </span>
  );
}

export function ThemeGallery({ id = "themes", onPick }: { id?: string; onPick?: () => void }) {
  const { theme, setTheme } = useTheme();
  const [filter, setFilter] = useState<Filter>("All");
  const shown = THEMES.filter((t) => matches(t, filter));

  const choose = (t: ThemeInfo) => { haptics.tap(); setTheme(t.name); };
  const chip = (on: boolean) => ({
    backgroundColor: on ? "var(--primary)" : "var(--card)",
    color: on ? "var(--primary-foreground)" : "var(--foreground)",
    border: "1px solid var(--border)",
  });

  return (
    <section className="space-y-4" aria-labelledby={`${id}-heading`}>
      <div>
        <h2 id={`${id}-heading`} className="text-lg font-semibold">Try the themes</h2>
        <p className="text-sm" style={{ color: "var(--muted-foreground)" }}>
          {THEMES.length} to pick from. Tap one and this page changes to match. The app on this device keeps your choice.
        </p>
      </div>

      <div className="flex gap-2 overflow-x-auto pb-1 -mx-5 px-5" role="group" aria-label="Filter themes">
        {FILTERS.map((f) => (
          <button key={f} onClick={() => setFilter(f)} aria-pressed={filter === f}
            className="tap flex-shrink-0 rounded-full px-4 py-2 text-sm font-semibold transition-transform active:scale-95" style={chip(filter === f)}>
            {f}
          </button>
        ))}
      </div>

      <ul className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-3">
        {shown.map((t) => (
          <li key={t.name}>
            <button onClick={() => { choose(t); onPick?.(); }} aria-pressed={theme === t.name}
              className="w-full rounded-xl p-1.5 transition-transform active:scale-95"
              style={{ border: theme === t.name ? "2px solid var(--foreground)" : "2px solid transparent" }}>
              <Mini t={t} />
              <span className="mt-1.5 flex items-center justify-center gap-1 text-xs font-semibold">
                {theme === t.name && <Check size={11} strokeWidth={3} aria-hidden />}
                {t.label}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
