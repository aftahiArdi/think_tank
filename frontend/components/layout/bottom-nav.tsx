"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { Lightbulb, Search, Library, Clapperboard, Plus, Users } from "lucide-react";
import { haptics } from "@/lib/haptics";

/** "stats" has no button here: it opens from the header. */
export type TabName = "ideas" | "search" | "feed" | "library" | "stats" | "rewind";

const tabs: { name: TabName; icon: typeof Lightbulb; label: string }[] = [
  { name: "ideas",     icon: Lightbulb, label: "Ideas"   },
  { name: "search",    icon: Search,    label: "Search"  },
  { name: "feed",      icon: Users,     label: "Feed"    },
  { name: "library",   icon: Library,   label: "Library" },
  { name: "rewind",    icon: Clapperboard, label: "Rewind" },
];

interface BottomNavProps {
  activeTab: TabName;
  onTabChange: (tab: TabName) => void;
  onAdd: () => void;
}

export function BottomNav({ activeTab, onTabChange, onAdd }: BottomNavProps) {
  const activeIndex = tabs.findIndex((t) => t.name === activeTab);
  const btnRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const containerRef = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState<{ x: number; w: number; animate: boolean }>({
    x: 0, w: 0, animate: false,
  });

  useLayoutEffect(() => {
    const container = containerRef.current;
    // `slide` only when the tab changes; a resize snaps the pill into place.
    const measure = (slide: boolean) => {
      const btn = btnRefs.current[activeIndex];
      if (!btn || !container) {
        setPill((prev) => ({ ...prev, w: 0, animate: false })); // Stats: no tab to mark
        return;
      }
      const b = btn.getBoundingClientRect();
      const c = container.getBoundingClientRect();
      // The pill is positioned inside the bar's border; themes draw 1–2px ones.
      const x = b.left - c.left - container.clientLeft;
      setPill((prev) =>
        prev.x === x && prev.w === b.width ? prev : { x, w: b.width, animate: slide && prev.w > 0 });
    };
    measure(true);
    if (!container) return;
    // The tabs change size without the tab changing: a theme switch (font,
    // letter-spacing, padding), a theme font finishing loading, rotation. The
    // pill was measured once per tab change, so it stayed at the old size and
    // place, out of line with the tab it marks (worst for Library, 4th along).
    const resized = new ResizeObserver(() => measure(false));
    resized.observe(container);
    btnRefs.current.forEach((btn) => btn && resized.observe(btn));
    const fontsLoaded = () => measure(false);
    document.fonts?.addEventListener?.("loadingdone", fontsLoaded);
    return () => {
      resized.disconnect();
      document.fonts?.removeEventListener?.("loadingdone", fontsLoaded);
    };
  }, [activeIndex]);

  return (
    <nav className="fixed bottom-0 left-0 right-0 z-50 flex justify-center items-end pointer-events-none"
      style={{ paddingBottom: "max(20px, env(safe-area-inset-bottom))" }}>
      <div className="relative flex items-center gap-2 pointer-events-auto">
        {/* Nav tabs */}
        <div
          ref={containerRef}
          className="tt-glass relative flex items-center p-1 rounded-2xl"
        >
          {pill.w > 0 && (
            <div
              className="tt-tab-pill absolute top-1 bottom-1 rounded-xl"
              // Moved with transform, not `left`: a transform runs on the GPU
              // compositor, so the slide stays smooth while the main thread is
              // busy rendering the tab being opened (animating `left` re-laid
              // the bar out every frame and stuttered on iPhone).
              style={{
                width: pill.w,
                left: 0,
                transform: `translate3d(${pill.x}px, 0, 0)`,
                willChange: "transform",
                backgroundColor: "var(--foreground)",
                transition: pill.animate
                  ? "transform 0.38s cubic-bezier(0.34, 1.56, 0.64, 1)"
                  : "none",
              }}
            />
          )}

          {tabs.map((tab, i) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.name;
            return (
              <button
                key={tab.name}
                ref={(el) => { btnRefs.current[i] = el; }}
                onClick={() => {
                  haptics.tap();
                  onTabChange(tab.name);
                }}
                aria-label={tab.label}
                aria-current={isActive ? "page" : undefined}
                title={`${tab.label} (${i + 1})`}
                className="relative z-10 flex flex-col items-center gap-0.5 px-3 py-2 rounded-xl active:scale-90"
                style={{
                  transition: "transform 0.3s cubic-bezier(0.34, 1.56, 0.64, 1)",
                }}
              >
                <Icon
                  size={17}
                  style={{
                    color: isActive ? "var(--background)" : "var(--muted-foreground)",
                    transition: "color 0.2s ease",
                  }}
                />
                <span
                  className="text-[9px] font-semibold tracking-wide"
                  style={{
                    color: isActive ? "var(--background)" : "var(--muted-foreground)",
                    transition: "color 0.2s ease",
                  }}
                >
                  {tab.label}
                </span>
              </button>
            );
          })}
        </div>

        {/* Add button */}
        <button
          onClick={() => {
            haptics.tap();
            onAdd();
          }}
          aria-label="New idea"
          title="New idea (N)"
          className="tt-fab w-14 h-14 rounded-2xl flex items-center justify-center shadow-lg active:scale-90"
          style={{
            background: "linear-gradient(135deg, var(--foreground), var(--muted-foreground))",
            color: "var(--background)",
            boxShadow: "0 4px 24px rgba(0,0,0,0.2), 0 1px 0 rgba(255,255,255,0.05) inset",
            transition: "transform 0.15s ease-out",
          }}
        >
          <Plus size={26} strokeWidth={2.5} />
        </button>
      </div>
    </nav>
  );
}
