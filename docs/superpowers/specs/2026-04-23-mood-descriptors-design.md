# Mood Descriptor Words — Design Spec

**Date:** 2026-04-23
**Status:** Approved

## Summary

After selecting a mood level (1–7), the user is shown a second step with Apple Health-style descriptor word chips. They pick one to add nuance to the entry. The descriptor is stored in the existing `label` column on the `moods` table. Logged descriptors surface when tapping/hovering a data point on the mood graph.

---

## Descriptor Word Lists

Based on Apple's official `HKStateOfMind.Label` enum (38 labels total), distributed across 7 valence levels using the Russell circumplex model of affect. Anxious appears in all three unpleasant levels.

```ts
MOOD_DESCRIPTORS: Record<MoodValue, string[]> = {
  1: ["Angry", "Anxious", "Disgusted", "Hopeless", "Overwhelmed", "Scared", "Stressed"],
  2: ["Anxious", "Ashamed", "Disappointed", "Discouraged", "Frustrated", "Guilty", "Lonely", "Sad", "Worried"],
  3: ["Anxious", "Annoyed", "Drained", "Embarrassed", "Irritated", "Jealous"],
  4: ["Calm", "Content", "Indifferent", "Surprised"],
  5: ["Amused", "Hopeful", "Peaceful", "Relieved"],
  6: ["Brave", "Confident", "Grateful", "Proud", "Satisfied"],
  7: ["Amazed", "Excited", "Happy", "Joyful", "Passionate"],
}
```

---

## Capture Flow — Two-Step MoodSheet

### Step 1 (existing, minor change)
- Slider 1–7, mood label below it (unchanged)
- Button changes from "Log mood" → **"Continue"**
- Tapping Continue advances to step 2

### Transition
- Step 1 content translates left (exit), step 2 content translates in from the right
- CSS transform + opacity, ~250ms ease
- Both steps live inside the same bottom sheet — no sheet resize

### Step 2
- Back chevron (top-left) returns to step 1; slider value is preserved
- Heading: `"What's making you feel [MOOD_LABELS[value]]?"`
- Descriptor chips rendered as a wrapping flex row
- Single-select: tapping a chip selects it, tapping again deselects
- Selected chip: filled with `MOOD_COLORS[value]`, white text
- Unselected chip: outlined border, muted foreground text
- **"Log mood" button is disabled until one chip is selected** (required, not skippable)
- On save: calls `logMood(value, label)` and closes the sheet

---

## Data Layer

### Backend — `POST /moods`
- Reads optional `label: string` from request body
- Writes it to the `label` column alongside `mood_value`
- No schema migration needed — column already exists and is nullable
- Old entries with `label = NULL` are unaffected

### Frontend — `logMood` signature
```ts
logMood(value: number, label: string): Promise<void>
```
Label is required at call-site (the UI enforces selection before enabling the button).

### Types
`Mood.label` is already `string | null` — no change needed.

---

## Graph Tooltip — Viewing Descriptors

### Hit targets
Each data point gets a transparent `<circle r={12}>` stacked over the visible `<circle r={2.5}>`. This gives a ~24px touch target regardless of point density.

### Point data
`points` array extended from `{x, y, value, id}` to `{x, y, value, id, label, timestamp}`.

### Active point state
`activePoint: Point | null` in `MoodGraph` component state.

- **Desktop:** `onMouseEnter` on the hit target sets `activePoint`; `onMouseLeave` clears it
- **Mobile:** `onTouchStart` on the hit target sets `activePoint`; a `document` `touchstart` listener (registered while a point is active) clears it when the user taps outside the graph

### Tooltip rendering
Tooltip is an **absolutely-positioned div** over the SVG wrapper (`position: relative` on wrapper):

```
left: (point.x / 320) * 100%
top:  (point.y / 140) * 100%
transform: translate(-50%, calc(-100% - 10px))   ← above the point
```

Edge overflow guard: if `point.x < 80` (near left edge) pin to `left: 8px`; if `point.x > 240` (near right edge) pin to `right: 8px`.

**Tooltip contents:**
- Date + time (e.g. "Apr 21 · 3:42 PM")
- Mood level label (e.g. "Pleasant") in the mood's color
- Descriptor word (e.g. "Grateful") — only rendered if `label !== null`

Tooltip has a small drop shadow, rounded corners, and uses `--card` background to match the graph card.

---

## Files Changed

| File | Change |
|------|--------|
| `frontend/lib/mood.ts` | Add `MOOD_DESCRIPTORS` |
| `frontend/components/mood/mood-sheet.tsx` | Two-step flow, slide animation, descriptor chips |
| `frontend/lib/api.ts` | `logMood(value, label)` |
| `frontend/lib/hooks/use-moods.ts` | Update `logMood` signature |
| `app.py` | `POST /moods` reads and writes `label` |
| `frontend/components/mood/mood-graph.tsx` | Hit targets, `activePoint` state, tooltip div |

---

## Out of Scope

- Viewing a list/history of all descriptors (future)
- Multi-select descriptors (single only, matching user spec)
- Editing a descriptor after logging
