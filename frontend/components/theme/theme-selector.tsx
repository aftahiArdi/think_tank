"use client";

import { Check } from "lucide-react";
import { useTheme } from "@/components/theme/theme-provider";
import { THEMES } from "@/lib/themes";

export function ThemeSelector() {
  const { theme, setTheme } = useTheme();

  const by = THEMES.find((t) => t.name === theme)?.by;

  return (
    <div>
      <p className="text-[11px] uppercase tracking-wider mb-3" style={{ color: "var(--muted-foreground)" }}>
        Theme
      </p>
      <div className="grid grid-cols-4 gap-2">
        {THEMES.map((t) => {
          const active = theme === t.name;
          return (
            <button
              key={t.name}
              onClick={() => setTheme(t.name)}
              className="flex flex-col items-center gap-1.5 p-2 rounded-xl active:scale-95 transition-transform"
              style={{
                backgroundColor: t.bg,
                border: active ? "2px solid var(--foreground)" : "1px solid var(--border)",
              }}
            >
              {/* colour chips */}
              <div className="flex gap-0.5">
                <div className="w-3 h-3 rounded-sm" style={{ background: t.bg, border: "1px solid rgba(255,255,255,0.15)" }} />
                <div className="w-3 h-3 rounded-sm" style={{ background: t.card }} />
                <div className="w-3 h-3 rounded-sm" style={{ background: t.accent }} />
              </div>
              <span
                className="text-[9px] font-medium leading-none"
                style={{ color: t.accent }}
              >
                {active && <Check size={9} strokeWidth={3} className="inline-block align-[-1px] mr-0.5" />}{t.label}
              </span>
            </button>
          );
        })}
      </div>
      {by && (
        <a href={by.url} target="_blank" rel="noreferrer" className="block mt-3 text-xs underline" style={{ color: "var(--muted-foreground)" }}>
          Art by {by.name}
        </a>
      )}
    </div>
  );
}
