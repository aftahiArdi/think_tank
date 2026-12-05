"use client";

import { useEffect, useMemo, useState } from "react";
import useSWR, { mutate as globalMutate } from "swr";
import { ChevronLeft, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { haptics } from "@/lib/haptics";
import { useMoods } from "@/lib/hooks/use-moods";
import { fetchMoods } from "@/lib/api";
import { MoodSlider } from "./mood-slider";
import {
  MOOD_LABELS,
  MOOD_WORDS,
  colorForValue,
  type MoodValue,
} from "@/lib/mood";

// Words typed with "+ Your own", per mood level, so they come back next time
// even before the check-in that used them has synced.
const CUSTOM_KEY = "tt-mood-words";
type CustomWords = Record<string, string[]>; // level -> words, newest first

function readCustom(): CustomWords {
  try {
    return JSON.parse(localStorage.getItem(CUSTOM_KEY) || "{}") as CustomWords;
  } catch {
    return {};
  }
}

function rememberCustom(value: number, word: string) {
  try {
    const all = readCustom();
    const k = String(value);
    all[k] = [word, ...(all[k] || []).filter((w) => w.toLowerCase() !== word.toLowerCase())].slice(0, 12);
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(all));
  } catch {
    /* storage unavailable */
  }
}

function Chip({ word, active, color, onClick }: { word: string; active: boolean; color: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="px-3 py-1.5 rounded-full text-sm font-medium"
      style={{
        backgroundColor: active ? color : "transparent",
        color: active ? "#fff" : "var(--muted-foreground)",
        border: `1px solid ${active ? color : "var(--border)"}`,
        transition: "background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease",
      }}
    >
      {word}
    </button>
  );
}

function RowLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-[11px] uppercase tracking-wider mb-2" style={{ color: "var(--muted-foreground)" }}>
      {children}
    </p>
  );
}

interface MoodSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function MoodSheet({ open, onOpenChange }: MoodSheetProps) {
  const [value, setValue] = useState(4);
  const [step, setStep] = useState<"slider" | "descriptors">("slider");
  const [selectedLabel, setSelectedLabel] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { logMood } = useMoods();
  const [ownOpen, setOwnOpen] = useState(false);
  const [ownText, setOwnText] = useState("");
  const [custom, setCustom] = useState<CustomWords>({});
  // Stays on screen for a moment after closing, so it can slide back down.
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  useEffect(() => {
    if (open || !mounted) return;
    const t = setTimeout(() => setMounted(false), 260);
    return () => clearTimeout(t);
  }, [open, mounted]);
  // A year of check-ins (a few KB), only while the sheet is open, so the words
  // you actually use can float to the front.
  const { data: year } = useSWR(open ? "moods-365" : null, () => fetchMoods(365));

  useEffect(() => {
    if (open) {
      document.body.style.overflow = "hidden";
      setValue(4);
      setStep("slider");
      setSelectedLabel(null);
      setOwnOpen(false);
      setOwnText("");
      setCustom(readCustom());
    } else {
      document.body.style.overflow = "";
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [open]);

  // Reset selected label when mood value changes on step 1
  useEffect(() => {
    setSelectedLabel(null);
  }, [value]);

  const handleContinue = () => {
    haptics.tap();
    setStep("descriptors");
  };

  const handleBack = () => {
    setStep("slider");
    setSelectedLabel(null);
  };

  const handleSave = async () => {
    if (saving || !selectedLabel) return;
    setSaving(true);
    haptics.success();
    try {
      await logMood(value, selectedLabel);
      globalMutate("moods-365").catch(() => {});
      toast.success("Mood logged");
      onOpenChange(false);
    } catch (e) {
      toast.error(
        `Failed to log mood: ${e instanceof Error ? e.message : "unknown error"}`,
      );
    } finally {
      setSaving(false);
    }
  };

  // "Yours": words typed before at this level, then the ones you pick most
  // here (2+ times in the last year). The energy rows show the rest.
  const rows = useMemo(() => {
    const level = value as MoodValue;
    const counts = new Map<string, number>();
    for (const m of year?.moods ?? []) {
      if (m.mood_value === level && m.label) counts.set(m.label, (counts.get(m.label) ?? 0) + 1);
    }
    const typed = custom[String(level)] ?? [];
    const frequent = [...counts.entries()]
      .filter(([, n]) => n >= 2)
      .sort((a, b) => b[1] - a[1])
      .map(([w]) => w);
    const yours: string[] = [];
    for (const w of [...frequent, ...typed]) {
      if (!yours.some((y) => y.toLowerCase() === w.toLowerCase())) yours.push(w);
    }
    const mine = yours.slice(0, 8);
    const taken = new Set(mine.map((w) => w.toLowerCase()));
    const rest = (ws: string[]) => ws.filter((w) => !taken.has(w.toLowerCase()));
    return { yours: mine, high: rest(MOOD_WORDS[level].high), low: rest(MOOD_WORDS[level].low) };
  }, [value, year, custom]);

  const addOwn = () => {
    const word = ownText.trim().replace(/\s+/g, " ").slice(0, 30);
    if (!word) return;
    const nice = word.charAt(0).toUpperCase() + word.slice(1);
    rememberCustom(value, nice);
    setCustom(readCustom());
    setSelectedLabel(nice);
    setOwnText("");
    setOwnOpen(false);
  };

  if (!mounted) return null;

  const moodColor = colorForValue(value);
  const moodLabel = MOOD_LABELS[value as MoodValue];

  return (
    <>
      <div
        className="tt-scrim fixed inset-0 z-40"
        data-closing={!open || undefined}
        style={{ backgroundColor: "rgba(0,0,0,0.5)" }}
        onClick={() => onOpenChange(false)}
      />

      <div
        className="tt-rise fixed left-0 right-0 bottom-0 z-50 rounded-t-2xl flex flex-col"
        data-closing={!open || undefined}
        style={{
          backgroundColor: "var(--background)",
          // Always on the bottom edge and always the same height. Following the
          // visible area, or sizing to words that load a moment later, made it
          // jump and jitter on iPhones.
          height: "min(460px, 80dvh)",
          borderTop: "1px solid var(--border)",
          overflow: "hidden",
        }}
      >
        {/* Drag handle */}
        <div className="flex justify-center pt-3 pb-2 flex-shrink-0">
          <div
            className="w-9 h-1 rounded-full"
            style={{ backgroundColor: "var(--border)" }}
          />
        </div>

        {/* Header */}
        <div className="flex items-center justify-between px-4 pb-3 flex-shrink-0">
          {step === "descriptors" ? (
            <button
              onClick={handleBack}
              aria-label="Back"
              className="tap w-7 h-7 rounded-full flex items-center justify-center"
              style={{ backgroundColor: "var(--muted)" }}
            >
              <ChevronLeft size={16} style={{ color: "var(--muted-foreground)" }} />
            </button>
          ) : (
            <span
              className="text-base font-semibold"
              style={{ color: "var(--foreground)" }}
            >
              How are you feeling?
            </span>
          )}

          {step === "descriptors" && (
            <span
              className="text-base font-semibold"
              style={{ color: "var(--foreground)" }}
            >
              {moodLabel}
            </span>
          )}

          <button
            onClick={() => onOpenChange(false)}
            aria-label="Close"
            className="tt-x tap w-7 h-7 rounded-full flex items-center justify-center"
            style={{ backgroundColor: "var(--muted)" }}
          >
            <X size={14} style={{ color: "var(--muted-foreground)" }} />
          </button>
        </div>

        {/* Sliding content area */}
        <div
          style={{
            display: "flex",
            flex: 1,
            overflow: "hidden",
            minHeight: 0,
          }}
        >
          {/* Step 1 — Slider */}
          <div
            style={{
              minWidth: "100%",
              transform: step === "slider" ? "translateX(0)" : "translateX(-100%)",
              transition: "transform 250ms ease",
              overflow: "hidden auto",
              display: "flex",
              flexDirection: "column",
            }}
          >
            <div
              className="px-4 space-y-8 my-auto"
              style={{ paddingBottom: "max(24px, env(safe-area-inset-bottom))", paddingTop: "24px" }}
            >
              <MoodSlider value={value} onChange={setValue} />

              <button
                onClick={handleContinue}
                className="tt-primary w-full py-3.5 rounded-xl text-sm font-semibold"
                style={{
                  backgroundColor: "var(--foreground)",
                  color: "var(--background)",
                }}
              >
                Continue
              </button>
            </div>
          </div>

          {/* Step 2 — Descriptors */}
          <div
            style={{
              minWidth: "100%",
              transform: step === "descriptors" ? "translateX(-100%)" : "translateX(0)",
              transition: "transform 250ms ease",
              overflow: "hidden auto",
              display: "flex",
              flexDirection: "column",
            }}
          >
            <div
              className="px-4"
              style={{ paddingTop: "8px" }}
            >
              <p
                className="text-sm mb-5"
                style={{ color: "var(--muted-foreground)" }}
              >
                What&apos;s making you feel {moodLabel.toLowerCase()}?
              </p>

              <div className="space-y-4 mb-5">
                {rows.yours.length > 0 && (
                  <div>
                    <RowLabel>Yours</RowLabel>
                    <div className="flex flex-wrap gap-2">
                      {rows.yours.map((w) => (
                        <Chip key={w} word={w} active={w === selectedLabel} color={moodColor}
                          onClick={() => setSelectedLabel(w === selectedLabel ? null : w)} />
                      ))}
                    </div>
                  </div>
                )}
                {([["Higher energy", rows.high], ["Lower energy", rows.low]] as const).map(([title, words]) =>
                  words.length > 0 && (
                    <div key={title}>
                      <RowLabel>{title}</RowLabel>
                      <div className="flex flex-wrap gap-2">
                        {words.map((w) => (
                          <Chip key={w} word={w} active={w === selectedLabel} color={moodColor}
                            onClick={() => setSelectedLabel(w === selectedLabel ? null : w)} />
                        ))}
                      </div>
                    </div>
                  ),
                )}
                <div className="flex flex-wrap gap-2">
                  {selectedLabel && ![...rows.yours, ...rows.high, ...rows.low].includes(selectedLabel) && (
                    <Chip word={selectedLabel} active color={moodColor} onClick={() => setSelectedLabel(null)} />
                  )}
                  {ownOpen ? (
                    <form
                      onSubmit={(e) => { e.preventDefault(); addOwn(); }}
                      className="flex items-center gap-1 rounded-full pl-3 pr-1 py-0.5"
                      style={{ border: `1px solid ${moodColor}` }}
                    >
                      <input
                        autoFocus
                        value={ownText}
                        onChange={(e) => setOwnText(e.target.value)}
                        onBlur={() => { if (!ownText.trim()) setOwnOpen(false); }}
                        maxLength={30}
                        placeholder="Your word"
                        enterKeyHint="done"
                        autoCapitalize="none"
                        className="bg-transparent text-sm w-32 outline-none py-1"
                        style={{ color: "var(--foreground)" }}
                      />
                      <button type="submit" disabled={!ownText.trim()}
                        className="px-2.5 py-1 rounded-full text-xs font-semibold disabled:opacity-40"
                        style={{ backgroundColor: moodColor, color: "#fff" }}>
                        Add
                      </button>
                    </form>
                  ) : (
                    <button
                      onClick={() => setOwnOpen(true)}
                      className="px-3 py-1.5 rounded-full text-sm font-medium flex items-center gap-1"
                      style={{ color: "var(--muted-foreground)", border: "1px dashed var(--border)" }}
                    >
                      <Plus size={13} /> Your own
                    </button>
                  )}
                </div>
              </div>

              <div className="sticky bottom-0 -mx-4 px-4 pt-3"
                style={{
                  paddingBottom: "max(24px, env(safe-area-inset-bottom))",
                  background: "linear-gradient(transparent, var(--background) 12px)",
                }}>
              <button
                onClick={handleSave}
                disabled={saving || !selectedLabel}
                className="tt-primary w-full py-3.5 rounded-xl text-sm font-semibold"
                style={{
                  backgroundColor:
                    saving || !selectedLabel ? "var(--muted)" : "var(--foreground)",
                  color:
                    saving || !selectedLabel
                      ? "var(--muted-foreground)"
                      : "var(--background)",
                  transition: "background-color 0.15s ease, color 0.15s ease",
                  cursor: selectedLabel && !saving ? "pointer" : "not-allowed",
                }}
              >
                {saving ? "Saving…" : "Log mood"}
              </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
