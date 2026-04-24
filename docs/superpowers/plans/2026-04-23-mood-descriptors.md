# Mood Descriptor Words Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a two-step mood logging flow where users pick a descriptor word after selecting their mood level, store it in the existing `label` column, and surface it on the mood graph via tap/hover tooltip.

**Architecture:** The capture flow is split into two steps inside the existing `MoodSheet` bottom sheet — step 1 is the slider, step 2 is descriptor chips that slide in from the right. The descriptor is stored in the `label` column (already exists, always NULL today). The mood graph grows hit-target circles and a positioned tooltip div that shows on hover (desktop) and tap (mobile).

**Tech Stack:** Flask (Python), Next.js App Router, TypeScript, Tailwind, SVG, SWR, CSS transitions

---

## File Map

| File | Change |
|------|--------|
| `frontend/lib/mood.ts` | Add `MOOD_DESCRIPTORS` constant |
| `app.py` | `POST /moods` reads `label` from body and writes it |
| `frontend/lib/api.ts` | `logMood(mood_value, label)` — add label param |
| `frontend/lib/hooks/use-moods.ts` | `logMood(value, label)` — thread label through |
| `frontend/components/mood/mood-sheet.tsx` | Two-step flow, slide animation, chips |
| `frontend/components/mood/mood-graph.tsx` | Hit targets, `activePoint` state, tooltip div |

---

## Task 1: Add MOOD_DESCRIPTORS to mood.ts

**Files:**
- Modify: `frontend/lib/mood.ts`

- [ ] **Step 1: Add the descriptor map**

Open `frontend/lib/mood.ts` and append after the existing exports:

```ts
export const MOOD_DESCRIPTORS: Record<MoodValue, string[]> = {
  1: ["Angry", "Anxious", "Disgusted", "Hopeless", "Overwhelmed", "Scared", "Stressed"],
  2: ["Anxious", "Ashamed", "Disappointed", "Discouraged", "Frustrated", "Guilty", "Lonely", "Sad", "Worried"],
  3: ["Anxious", "Annoyed", "Drained", "Embarrassed", "Irritated", "Jealous"],
  4: ["Calm", "Content", "Indifferent", "Surprised"],
  5: ["Amused", "Hopeful", "Peaceful", "Relieved"],
  6: ["Brave", "Confident", "Grateful", "Proud", "Satisfied"],
  7: ["Amazed", "Excited", "Happy", "Joyful", "Passionate"],
};
```

- [ ] **Step 2: Verify TypeScript accepts it**

```bash
cd /home/ardi/Projects/think_tank/frontend && npx tsc --noEmit 2>&1 | grep mood
```

Expected: no output (no errors in mood.ts).

- [ ] **Step 3: Commit**

```bash
git add frontend/lib/mood.ts
git commit -m "feat: add MOOD_DESCRIPTORS per valence level"
```

---

## Task 2: Update Flask POST /moods to accept label

**Files:**
- Modify: `app.py:1079-1110`
- Create: `test_mood_label.py` (minimal backend test)

- [ ] **Step 1: Write the failing test**

Create `/home/ardi/Projects/think_tank/test_mood_label.py`:

```python
import pytest
import json
import sys
import os

sys.path.insert(0, os.path.dirname(__file__))

# Patch DB path to use in-memory SQLite so tests don't touch notes.db
import app as flask_app

@pytest.fixture
def client(tmp_path, monkeypatch):
    db_path = str(tmp_path / "test.db")
    monkeypatch.setattr(flask_app, "DB_PATH", db_path)
    flask_app.init_db()
    flask_app.app.config["TESTING"] = True
    # Bypass auth: patch get_user_id to always return 1
    monkeypatch.setattr(flask_app, "get_user_id", lambda: 1)
    with flask_app.app.test_client() as c:
        yield c

def test_create_mood_stores_label(client):
    res = client.post(
        "/moods",
        data=json.dumps({"mood_value": 6, "label": "Grateful"}),
        content_type="application/json",
    )
    assert res.status_code == 201
    data = res.get_json()
    assert data["label"] == "Grateful"
    assert data["mood_value"] == 6

def test_create_mood_without_label(client):
    res = client.post(
        "/moods",
        data=json.dumps({"mood_value": 4}),
        content_type="application/json",
    )
    assert res.status_code == 201
    assert res.get_json()["label"] is None
```

- [ ] **Step 2: Run to confirm it fails**

```bash
cd /home/ardi/Projects/think_tank && .venv/bin/pytest test_mood_label.py -v 2>&1 | tail -20
```

Expected: `test_create_mood_stores_label FAILED` — label comes back as `None` because the endpoint doesn't read it yet.

- [ ] **Step 3: Update the endpoint in app.py**

Find `create_mood()` (around line 1080). Replace the body of the function so it reads and writes `label`:

```python
@app.route('/moods', methods=['POST'])
def create_mood():
    user_id = get_user_id()
    if user_id is None:
        return jsonify({'error': 'Unauthorized'}), 401

    data = request.get_json() or {}
    mood_value = data.get('mood_value')
    if not isinstance(mood_value, int) or mood_value < 1 or mood_value > 7:
        return jsonify({'error': 'mood_value must be an integer 1-7'}), 400

    label = data.get('label') or None
    if label is not None and not isinstance(label, str):
        return jsonify({'error': 'label must be a string'}), 400

    try:
        conn = get_conn()
        cursor = conn.cursor()
        vancouver_time = datetime.now(VANCOUVER_TZ).strftime("%Y-%m-%d %H:%M:%S")
        cursor.execute(
            'INSERT INTO moods (mood_value, timestamp, user_id, label) VALUES (?, ?, ?, ?)',
            (mood_value, vancouver_time, user_id, label)
        )
        mood_id = cursor.lastrowid
        conn.commit()
        conn.close()
        return jsonify({
            'id': mood_id,
            'mood_value': mood_value,
            'timestamp': vancouver_time,
            'label': label,
            'cause': None,
            'idea_id': None,
        }), 201
    except Exception as e:
        return jsonify({'error': str(e)}), 500
```

- [ ] **Step 4: Run tests to confirm they pass**

```bash
cd /home/ardi/Projects/think_tank && .venv/bin/pytest test_mood_label.py -v 2>&1 | tail -10
```

Expected:
```
test_mood_label.py::test_create_mood_stores_label PASSED
test_mood_label.py::test_create_mood_without_label PASSED
2 passed
```

- [ ] **Step 5: Commit**

```bash
git add app.py test_mood_label.py
git commit -m "feat: POST /moods accepts and stores label"
```

---

## Task 3: Update frontend API layer

**Files:**
- Modify: `frontend/lib/api.ts:299-306`
- Modify: `frontend/lib/hooks/use-moods.ts:15-18`

- [ ] **Step 1: Update logMood in api.ts**

Replace lines 299–306 in `frontend/lib/api.ts`:

```ts
export async function logMood(mood_value: number, label: string) {
  const res = await fetch(`${API_BASE}/moods`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mood_value, label }),
  });
  return handleResponse<import("./types").Mood>(res);
}
```

- [ ] **Step 2: Update logMood in use-moods.ts**

Replace the `logMood` function inside `useMoods` (lines 15–18):

```ts
async function logMood(value: number, label: string) {
  const mood = await logMoodApi(value, label);
  await mutate();
  return mood;
}
```

- [ ] **Step 3: Type-check**

```bash
cd /home/ardi/Projects/think_tank/frontend && npx tsc --noEmit 2>&1 | grep -E "api|moods"
```

Expected: no output. If `mood-sheet.tsx` errors about the `logMood` signature, that's expected — it's fixed in Task 4.

- [ ] **Step 4: Commit**

```bash
git add frontend/lib/api.ts frontend/lib/hooks/use-moods.ts
git commit -m "feat: thread label through logMood API layer"
```

---

## Task 4: Build two-step MoodSheet

**Files:**
- Modify: `frontend/components/mood/mood-sheet.tsx`

The full replacement for `mood-sheet.tsx`. Read the current file first, then replace entirely with the version below.

- [ ] **Step 1: Replace mood-sheet.tsx**

```tsx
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
```

- [ ] **Step 2: Type-check**

```bash
cd /home/ardi/Projects/think_tank/frontend && npx tsc --noEmit 2>&1 | grep mood-sheet
```

Expected: no output.

- [ ] **Step 3: Rebuild frontend and smoke-test**

```bash
cd /home/ardi/Projects/think_tank && docker compose build --no-cache nextjs && docker compose up -d --force-recreate nextjs
```

Open http://localhost:3004, tap the mood button in the header:
1. Step 1 shows slider + "Continue" button
2. Tap "Continue" → content slides left, descriptor chips appear
3. Tapping a chip highlights it in the mood's color
4. "Log mood" is greyed out until a chip is selected
5. Back chevron returns to step 1 with slider value preserved
6. Selecting a chip and tapping "Log mood" → success toast → sheet closes

- [ ] **Step 4: Commit**

```bash
git add frontend/components/mood/mood-sheet.tsx
git commit -m "feat: two-step mood sheet with descriptor chips"
```

---

## Task 5: Add tap/hover tooltip to MoodGraph

**Files:**
- Modify: `frontend/components/mood/mood-graph.tsx`

Full replacement for `mood-graph.tsx`.

- [ ] **Step 1: Replace mood-graph.tsx**

```tsx
"use client";

import { useMemo, useState, useEffect } from "react";
import type { Mood } from "@/lib/types";
import { MOOD_COLORS, colorForValue, labelForValue } from "@/lib/mood";

interface MoodGraphProps {
  moods: Mood[];
  days: number;
}

interface Point {
  id: number;
  x: number;
  y: number;
  value: number;
  label: string | null;
  timestamp: string;
}

const WIDTH = 320;
const HEIGHT = 140;
const PADDING_X = 14;
const PADDING_TOP = 12;
const PADDING_BOTTOM = 18;

function tsToMs(ts: string): number {
  const [date, time] = ts.split(" ");
  const [y, mo, d] = date.split("-").map(Number);
  const [h, mi, s] = (time || "0:0:0").split(":").map(Number);
  return new Date(y, mo - 1, d, h, mi, s).getTime();
}

function formatTimestamp(ts: string): string {
  const [date, time] = ts.split(" ");
  const [y, mo, d] = date.split("-").map(Number);
  const [h, mi] = (time || "0:0").split(":").map(Number);
  const dt = new Date(y, mo - 1, d, h, mi);
  return (
    dt.toLocaleDateString("en-US", { month: "short", day: "numeric" }) +
    " · " +
    dt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
  );
}

export function MoodGraph({ moods, days }: MoodGraphProps) {
  const [activePoint, setActivePoint] = useState<Point | null>(null);

  // Clear active point on outside touch
  useEffect(() => {
    if (!activePoint) return;
    const clear = () => setActivePoint(null);
    document.addEventListener("touchstart", clear);
    return () => document.removeEventListener("touchstart", clear);
  }, [activePoint]);

  const { points, segments, xTicks } = useMemo(() => {
    const now = Date.now();
    const startMs = now - days * 24 * 60 * 60 * 1000;
    const sorted = [...moods]
      .map((m) => ({ ...m, ms: tsToMs(m.timestamp) }))
      .filter((m) => m.ms >= startMs)
      .sort((a, b) => a.ms - b.ms);

    const innerW = WIDTH - PADDING_X * 2;
    const innerH = HEIGHT - PADDING_TOP - PADDING_BOTTOM;

    const dataMin = sorted.length > 0 ? sorted[0].ms : startMs;
    const dataMax = sorted.length > 1 ? sorted[sorted.length - 1].ms : dataMin + 1;
    const padding = sorted.length > 1 ? (dataMax - dataMin) * 0.05 : 12 * 60 * 60 * 1000;
    const rangeStart = dataMin - padding;
    const rangeEnd = dataMax + padding;
    const range = Math.max(1, rangeEnd - rangeStart);

    const pts: Point[] = sorted.map((m) => ({
      id: m.id,
      x: PADDING_X + ((m.ms - rangeStart) / range) * innerW,
      y: PADDING_TOP + ((7 - m.mood_value) / 6) * innerH,
      value: m.mood_value,
      label: m.label,
      timestamp: m.timestamp,
    }));

    const segs: { x1: number; y1: number; x2: number; y2: number; color: string }[] = [];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      segs.push({
        x1: a.x, y1: a.y,
        x2: b.x, y2: b.y,
        color: colorForValue((a.value + b.value) / 2),
      });
    }

    const ticks: { x: number; label: string }[] = [];
    const tickCount = 4;
    for (let i = 0; i <= tickCount; i++) {
      const t = rangeStart + (range * i) / tickCount;
      const d = new Date(t);
      ticks.push({
        x: PADDING_X + (innerW * i) / tickCount,
        label: d.toLocaleDateString("en-US", { month: "short", day: "numeric" }),
      });
    }

    return { points: pts, segments: segs, xTicks: ticks };
  }, [moods, days]);

  if (points.length === 0) {
    return (
      <div
        className="rounded-xl p-6 text-center"
        style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
      >
        <p className="text-xs" style={{ color: "var(--muted-foreground)" }}>
          No moods logged yet. Tap the smile in the header to add your first.
        </p>
      </div>
    );
  }

  const gridYValues = [1, 2, 3, 4, 5, 6, 7];
  const innerH = HEIGHT - PADDING_TOP - PADDING_BOTTOM;

  // Tooltip left% with edge clamping
  const tooltipStyle = activePoint
    ? {
        position: "absolute" as const,
        top: `${(activePoint.y / HEIGHT) * 100}%`,
        transform: "translate(-50%, calc(-100% - 10px))",
        ...(activePoint.x < 80
          ? { left: "8px", transform: "translate(0, calc(-100% - 10px))" }
          : activePoint.x > 240
          ? { right: "8px", left: "auto", transform: "translate(0, calc(-100% - 10px))" }
          : { left: `${(activePoint.x / WIDTH) * 100}%` }),
        zIndex: 10,
        pointerEvents: "none" as const,
      }
    : undefined;

  return (
    <div
      className="rounded-xl p-3"
      style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
    >
      <div style={{ position: "relative" }}>
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          width="100%"
          height="auto"
          preserveAspectRatio="none"
          style={{ display: "block" }}
        >
          {gridYValues.map((v) => {
            const y = PADDING_TOP + ((7 - v) / 6) * innerH;
            return (
              <line
                key={v}
                x1={PADDING_X} x2={WIDTH - PADDING_X}
                y1={y} y2={y}
                stroke="var(--border)"
                strokeWidth={0.5}
                opacity={v === 4 ? 0.8 : 0.3}
                strokeDasharray={v === 4 ? undefined : "2 3"}
              />
            );
          })}

          {segments.map((s, i) => (
            <line
              key={i}
              x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2}
              stroke={s.color} strokeWidth={2} strokeLinecap="round"
            />
          ))}

          {/* Visible dots */}
          {points.map((p) => (
            <circle
              key={p.id}
              cx={p.x} cy={p.y} r={2.5}
              fill={colorForValue(p.value)}
              stroke="var(--background)" strokeWidth={1}
            />
          ))}

          {/* Hit targets — transparent, larger, rendered on top */}
          {points.map((p) => (
            <circle
              key={`hit-${p.id}`}
              cx={p.x} cy={p.y} r={12}
              fill="transparent"
              style={{ cursor: "pointer" }}
              onMouseEnter={() => setActivePoint(p)}
              onMouseLeave={() => setActivePoint(null)}
              onTouchStart={(e) => {
                e.stopPropagation();
                setActivePoint((prev) => (prev?.id === p.id ? null : p));
              }}
            />
          ))}

          {xTicks.map((t, i) => (
            <text
              key={i}
              x={t.x} y={HEIGHT - 4}
              fontSize={8}
              textAnchor={i === 0 ? "start" : i === xTicks.length - 1 ? "end" : "middle"}
              fill="var(--muted-foreground)"
            >
              {t.label}
            </text>
          ))}
        </svg>

        {/* Tooltip */}
        {activePoint && (
          <div
            style={{
              ...tooltipStyle,
              backgroundColor: "var(--card)",
              border: "1px solid var(--border)",
              borderRadius: "8px",
              padding: "6px 10px",
              boxShadow: "0 2px 8px rgba(0,0,0,0.15)",
              whiteSpace: "nowrap",
            }}
          >
            <div className="text-xs" style={{ color: "var(--muted-foreground)" }}>
              {formatTimestamp(activePoint.timestamp)}
            </div>
            <div
              className="text-xs font-semibold"
              style={{ color: colorForValue(activePoint.value) }}
            >
              {labelForValue(activePoint.value)}
              {activePoint.label && (
                <span style={{ color: "var(--foreground)", fontWeight: 400 }}>
                  {" · "}{activePoint.label}
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="flex justify-between mt-2 px-1">
        <div className="flex items-center gap-1">
          <div className="w-2 h-2 rounded-full" style={{ backgroundColor: MOOD_COLORS[1] }} />
          <span className="text-[9px]" style={{ color: "var(--muted-foreground)" }}>Unpleasant</span>
        </div>
        <div className="flex items-center gap-1">
          <span className="text-[9px]" style={{ color: "var(--muted-foreground)" }}>Pleasant</span>
          <div className="w-2 h-2 rounded-full" style={{ backgroundColor: MOOD_COLORS[7] }} />
        </div>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Type-check**

```bash
cd /home/ardi/Projects/think_tank/frontend && npx tsc --noEmit 2>&1 | grep mood-graph
```

Expected: no output.

- [ ] **Step 3: Rebuild and smoke-test**

```bash
cd /home/ardi/Projects/think_tank && docker compose build --no-cache nextjs && docker compose up -d --force-recreate nextjs
```

Open http://localhost:3004 → Stats tab → mood graph:

**Desktop:** Hover over a data point → tooltip appears above the point with date, mood level (colored), and descriptor (if one was logged). Moving away clears it. Points near the left edge: tooltip pins to left. Points near right edge: tooltip pins to right.

**Mobile / iPhone:** Tap a data point → tooltip appears. Tap anywhere else → tooltip disappears. Tap the same point again → tooltip disappears.

Log a new mood with a descriptor, then verify the new point's tooltip shows the descriptor word.

- [ ] **Step 4: Commit**

```bash
git add frontend/components/mood/mood-graph.tsx
git commit -m "feat: mood graph tap/hover tooltip with descriptor word"
```
