"use client";

import { Settings, BarChart3, PenLine } from "lucide-react";
import { CountUp } from "@/components/ui/count-up";
import { MoodButton } from "@/components/mood/mood-button";

export function Header({
  onSettingsClick,
  onStatsClick,
  statsActive,
  onMoodClick,
  onWriteClick,
  ideaCount = 0,
}: {
  onSettingsClick: () => void;
  onStatsClick?: () => void;
  statsActive?: boolean;
  onMoodClick?: () => void;
  onWriteClick?: () => void;
  ideaCount?: number;
}) {
  return (
    <header
      className="tt-header flex items-center justify-between px-4 md:px-6 sticky top-0 z-40"
      style={{
        backgroundColor: "var(--tt-header-bg, color-mix(in oklab, var(--background) 82%, transparent))",
        backdropFilter: "saturate(1.4) blur(16px)",
        WebkitBackdropFilter: "saturate(1.4) blur(16px)",
        // The status bar's text only fills the top ~2/3 of the safe area on
        // Dynamic Island phones (about 40 of 62px), so the full inset left an
        // empty band above the title. 0.68x keeps ~15px clear of the clock there
        // and still clears a classic 20px status bar (25.6px).
        paddingTop: "calc(env(safe-area-inset-top) * 0.68 + 12px)",
        paddingBottom: 12,
      }}
    >
      <div>
        <h1 className="tt-title text-xl font-bold tracking-tight"
            style={{
              background: "linear-gradient(135deg, var(--foreground), var(--muted-foreground))",
              WebkitBackgroundClip: "text",
              WebkitTextFillColor: "transparent",
            }}>
          think tank
        </h1>
        {ideaCount > 0 && (
          <p className="text-[10px]" style={{ color: "var(--muted-foreground)" }}>
            <CountUp target={ideaCount} /> {ideaCount === 1 ? "idea" : "ideas"}
          </p>
        )}
      </div>
      <div className="flex items-center gap-2">
        {onWriteClick && (
          // Desktop only (mouse or trackpad on a wide window).
          <button
            onClick={onWriteClick}
            title="Distraction-free writing (W)"
            className="tt-key hidden [@media(min-width:768px)_and_(pointer:fine)]:flex h-9 px-3 rounded-[10px] items-center gap-1.5 text-xs font-semibold"
            style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)", color: "var(--muted-foreground)" }}
          >
            <PenLine size={15} /> Write
          </button>
        )}
        {onStatsClick && (
          <button
            onClick={onStatsClick}
            aria-label="Stats"
            aria-current={statsActive ? "page" : undefined}
            title="Stats (S)"
            className="tap tt-key w-9 h-9 rounded-[10px] flex items-center justify-center"
            style={{ backgroundColor: statsActive ? "var(--foreground)" : "var(--card)", border: "1px solid var(--border)" }}
          >
            <BarChart3 size={16} style={{ color: statsActive ? "var(--background)" : "var(--muted-foreground)" }} />
          </button>
        )}
        {onMoodClick && <MoodButton onClick={onMoodClick} />}
        <button
          onClick={onSettingsClick}
          aria-label="Settings"
          className="tap tt-key w-9 h-9 rounded-[10px] flex items-center justify-center"
          style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
        >
          <Settings size={16} style={{ color: "var(--muted-foreground)" }} />
        </button>
      </div>
    </header>
  );
}
