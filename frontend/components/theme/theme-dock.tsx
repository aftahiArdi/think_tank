"use client";

// The About page's theme switcher: always within reach, for someone who was
// just sent the link and has never opened the app.

import { useEffect, useRef, useState } from "react";
import { LayoutGrid, Link2, X } from "lucide-react";
import { toast } from "sonner";
import { useTheme } from "@/components/theme/theme-provider";
import { ThemeGallery } from "@/components/theme/theme-gallery";
import { THEMES, type ThemeInfo } from "@/lib/themes";
import { haptics } from "@/lib/haptics";

const dot = (t: ThemeInfo) => t.art
  ? `url("${t.art}") center / cover`
  : `linear-gradient(135deg, ${t.bg} 0 50%, ${t.accent} 50% 100%)`;

export function ThemeDock() {
  const { theme, setTheme } = useTheme();
  const [all, setAll] = useState(false);
  const strip = useRef<HTMLDivElement>(null);
  const linked = useRef(false);
  const current = THEMES.find((t) => t.name === theme) ?? THEMES[0];

  // A link like /about?theme=aero opens in that theme.
  useEffect(() => {
    const asked = new URLSearchParams(location.search).get("theme");
    const found = THEMES.find((t) => t.name === asked);
    // After the saved theme has been restored, so the link wins.
    const t = window.setTimeout(() => { if (found) setTheme(found.name); linked.current = true; }, 0);
    return () => window.clearTimeout(t);
    // Only on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Keep the address in step, so copying it shares what is on screen.
    if (linked.current) {
      const url = new URL(location.href);
      url.searchParams.set("theme", theme);
      history.replaceState(history.state, "", url);
    }
    const row = strip.current;
    const on = row?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (row && on) row.scrollTo({ left: on.offsetLeft - row.clientWidth / 2 + on.offsetWidth / 2, behavior: "smooth" });
  }, [theme]);

  useEffect(() => {
    if (!all) return;
    document.body.style.overflow = "hidden";
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setAll(false); };
    window.addEventListener("keydown", esc);
    return () => { document.body.style.overflow = ""; window.removeEventListener("keydown", esc); };
  }, [all]);

  const choose = (t: ThemeInfo) => { haptics.tap(); setTheme(t.name); };
  const copy = async () => {
    const url = new URL(location.href);
    url.searchParams.set("theme", theme);
    try { await navigator.clipboard.writeText(url.toString()); toast.success("Link copied"); }
    catch { toast.error("Couldn't copy the link"); }
  };

  const button = "w-10 h-10 flex-shrink-0 rounded-xl flex items-center justify-center transition-transform active:scale-90";
  const action = "tap h-8 flex items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold transition-transform active:scale-95";
  const face = { backgroundColor: "var(--background)", color: "var(--foreground)", border: "1px solid var(--border)" };

  return (
    <>
      {/* Full width and solid, so it also sits cleanly under an iPhone's status bar. */}
      <div className="fixed inset-x-0 top-0 z-40 pb-2.5"
        style={{ paddingTop: "max(10px, env(safe-area-inset-top))", backgroundColor: "var(--card)", borderBottom: "1px solid var(--border)", boxShadow: "0 10px 28px -14px rgba(0,0,0,0.7)" }}>
        <div role="region" aria-label="Theme switcher" className="mx-auto max-w-3xl">
          <div className="flex items-center justify-between gap-3 px-4">
            <div className="min-w-0 leading-tight" aria-live="polite">
              <p className="text-sm font-bold truncate">
                Theme: <span style={{ color: "var(--muted-foreground)" }}>{current.label}</span>
              </p>
              <p className="text-[11px] truncate h-4" style={{ color: "var(--muted-foreground)" }}>
                {current.by && <a href={current.by.url} target="_blank" rel="noreferrer" className="underline">Art by {current.by.name}</a>}
              </p>
            </div>
            <div className="flex gap-2 flex-shrink-0">
              <button onClick={() => setAll(true)} className={action} style={face}><LayoutGrid size={14} aria-hidden /> See all {THEMES.length}</button>
              <button onClick={copy} aria-label="Copy link to this theme" className={action} style={face}><Link2 size={14} aria-hidden /> Share</button>
            </div>
          </div>
          {/* Named choices: swipe sideways, tap one. The faded edge says there are more. */}
          <div ref={strip} className="relative mt-2 flex gap-2 overflow-x-auto pl-4 pr-14 py-1"
            style={{ scrollbarWidth: "none", maskImage: "linear-gradient(90deg, transparent, #000 16px, #000 calc(100% - 36px), transparent)", WebkitMaskImage: "linear-gradient(90deg, transparent, #000 16px, #000 calc(100% - 36px), transparent)" }}>
            {THEMES.map((t) => {
              const on = t.name === current.name;
              return (
                <button key={t.name} onClick={() => choose(t)} aria-pressed={on}
                  className="h-11 flex-shrink-0 flex items-center gap-2 rounded-full pl-2 pr-4 text-sm font-semibold transition-transform active:scale-95"
                  style={{ backgroundColor: on ? "var(--foreground)" : "var(--background)", color: on ? "var(--background)" : "var(--foreground)", border: "1px solid var(--border)" }}>
                  <span aria-hidden className="block w-7 h-7 rounded-full flex-shrink-0" style={{ background: dot(t), boxShadow: "inset 0 0 0 1px rgba(160,160,160,0.6)" }} />
                  {t.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {all && (
        <div role="dialog" aria-label="All themes" className="fixed inset-0 z-50 flex flex-col justify-end">
          <div className="tt-scrim absolute inset-0" style={{ backgroundColor: "rgba(0,0,0,0.55)" }} onClick={() => setAll(false)} />
          <div className="tt-rise relative flex flex-col rounded-t-2xl" style={{ height: "82dvh", backgroundColor: "var(--background)", borderTop: "1px solid var(--border)" }}>
            <div className="flex justify-end px-4 pt-3 flex-shrink-0">
              <button onClick={() => setAll(false)} aria-label="Close themes" className={button} style={{ ...face, backgroundColor: "var(--card)" }}><X size={18} /></button>
            </div>
            <div className="overflow-y-auto overflow-x-hidden px-5" style={{ paddingBottom: "max(24px, env(safe-area-inset-bottom))" }}>
              <div className="mx-auto max-w-3xl"><ThemeGallery id="sheet" onPick={() => setAll(false)} /></div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
