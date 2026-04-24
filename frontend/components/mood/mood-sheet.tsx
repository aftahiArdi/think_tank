"use client";

import { useEffect, useState } from "react";
import { ChevronLeft, X } from "lucide-react";
import { toast } from "sonner";
import { haptics } from "@/lib/haptics";
import { useMoods } from "@/lib/hooks/use-moods";
import { MoodSlider } from "./mood-slider";
import {
  MOOD_DESCRIPTORS,
  MOOD_LABELS,
  colorForValue,
  type MoodValue,
} from "@/lib/mood";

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

  useEffect(() => {
    if (open) {
      document.body.style.overflow = "hidden";
      setValue(4);
      setStep("slider");
      setSelectedLabel(null);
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

  if (!open) return null;

  const descriptors = MOOD_DESCRIPTORS[value as MoodValue];
  const moodColor = colorForValue(value);
  const moodLabel = MOOD_LABELS[value as MoodValue];

  return (
    <>
      <div
        className="fixed inset-0 z-40"
        style={{ backgroundColor: "rgba(0,0,0,0.5)" }}
        onClick={() => onOpenChange(false)}
      />

      <div
        className="fixed left-0 right-0 bottom-0 z-50 rounded-t-2xl flex flex-col"
        style={{
          backgroundColor: "var(--background)",
          maxHeight: "80dvh",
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
              className="w-7 h-7 rounded-full flex items-center justify-center"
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
            className="w-7 h-7 rounded-full flex items-center justify-center"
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
              className="px-4 space-y-8"
              style={{ paddingBottom: "max(24px, env(safe-area-inset-bottom))", paddingTop: "24px" }}
            >
              <MoodSlider value={value} onChange={setValue} />

              <button
                onClick={handleContinue}
                className="w-full py-3.5 rounded-xl text-sm font-semibold"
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
              style={{ paddingBottom: "max(24px, env(safe-area-inset-bottom))", paddingTop: "8px" }}
            >
              <p
                className="text-sm mb-5"
                style={{ color: "var(--muted-foreground)" }}
              >
                What&apos;s making you feel {moodLabel.toLowerCase()}?
              </p>

              <div className="flex flex-wrap gap-2 mb-8">
                {descriptors.map((word) => {
                  const active = word === selectedLabel;
                  return (
                    <button
                      key={word}
                      onClick={() => setSelectedLabel(active ? null : word)}
                      className="px-3 py-1.5 rounded-full text-sm font-medium"
                      style={{
                        backgroundColor: active ? moodColor : "transparent",
                        color: active ? "#fff" : "var(--muted-foreground)",
                        border: `1px solid ${active ? moodColor : "var(--border)"}`,
                        transition: "background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease",
                      }}
                    >
                      {word}
                    </button>
                  );
                })}
              </div>

              <button
                onClick={handleSave}
                disabled={saving || !selectedLabel}
                className="w-full py-3.5 rounded-xl text-sm font-semibold"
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
    </>
  );
}
