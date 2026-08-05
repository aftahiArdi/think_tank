# Feed Date Range Picker — Design

**Date:** 2026-08-03
**Status:** Approved, ready for implementation planning

## Problem

The main feed offers only `Today` and `All`. `All` is cursor-paginated 50 ideas at a
time, so reaching a specific past period means scrolling back through months of
history. There is no way to say "show me that week in March".

## Goal

Add a date-range mode to the main feed: quick presets for the common case, plus a
calendar for picking an arbitrary historical span, with visible indication of which
days actually contain ideas.

## Context measured from the live database

- 2447 ideas, 219 distinct days, spanning 2025-09-24 → 2026-08-03
- Average 7.6 ideas/day, maximum 62
- All per-day counts serialize to **3.8 KB** of JSON
- `idx_ideas_user_timestamp ON ideas(user_id, timestamp DESC)` already exists

The 3.8 KB figure is what justifies fetching the whole day-count map in one request
and caching it: month-flipping in the calendar then costs zero additional requests.
The existing index is what makes the range query cheap without schema changes.

## Non-goals

- Range filtering on search or starred views — main feed only.
- Persisting the selected range across app restarts.
- Any change to how ideas are captured, grouped, or rendered.

---

## 1. Backend (`app.py`)

### 1.1 Extend `GET /ideas`

Add optional `from` and `to` query params, both `YYYY-MM-DD`, both inclusive,
interpreted as Vancouver dates (consistent with the rest of the app).

Timestamps are stored as `'YYYY-MM-DD HH:MM:SS'` local strings, so the range
predicate is a plain string comparison that uses the existing index:

```sql
WHERE i.user_id = ?
  AND i.timestamp >= '<from> 00:00:00'
  AND i.timestamp <= '<to> 23:59:59'
```

Rules:

- `from` and `to` compose with the existing `before` cursor. When all three are
  present, `before` narrows within the range, so pagination works *inside* a range
  exactly as it does for the unfiltered feed.
- Both params are optional and independent: `from` alone means "since", `to` alone
  means "up to".
- Validation matches the existing `/ideas/by-date` endpoint: anything not matching
  `^\d{4}-\d{2}-\d{2}$` returns `400 {'error': 'Invalid date.'}`.
- If `from > to`, the backend returns `400`. The frontend never sends this (it swaps
  reversed selections before calling), but the endpoint must not silently return an
  empty list for what is really a malformed request.
- Response shape is unchanged: `{ideas: [...], next_before: string|null}`. The feed's
  rendering path therefore needs no changes.

The existing unfiltered and `before`-only code paths must keep working unchanged.

### 1.2 New `GET /ideas/day-counts`

Returns the full per-day idea count map for the authenticated user:

```json
{"counts": {"2026-03-04": 3, "2026-03-05": 11}}
```

- Single query: `SELECT substr(timestamp,1,10) AS d, COUNT(*) FROM ideas
  WHERE user_id = ? GROUP BY d`
- No params. Days with zero ideas are omitted rather than sent as `0`.
- `401` when unauthenticated, consistent with every other endpoint.

---

## 2. Calendar sheet (`frontend/components/ideas/date-range-sheet.tsx`)

A hand-rolled month grid inside the existing `vaul` drawer. No new dependency:
`react-day-picker` and `date-fns` are not installed, and the surrounding code
(pull-to-refresh, aurora, mood graph) is already hand-built. Hand-rolling keeps
control over touch-target sizing on iPhone, which is the only target that matters.

**Contents, top to bottom:**

1. **Presets row** — `Last 7 days`, `Last 30 days`, `This month`. Each computes a
   concrete `{from, to}` and applies it immediately, closing the sheet.
2. **Month grid** — `‹ Month YYYY ›` header. Navigation is clamped to the span the
   user actually has data for (earliest and latest keys in the day-count map), so
   there is no endless scrolling into empty years.
3. **Density dots** — a dot beneath each day number, derived from the day-count map:
   - 0 ideas: no dot
   - 1–3: faint
   - 4–9: medium
   - 10+: solid
4. **Footer** — the pending selection as `Mar 4 – 11 · 47 ideas`, where the count is
   summed from the already-loaded day-count map (no extra request). Plus an
   `Apply` action and a `Clear` action.

**Selection behaviour:**

- First tap sets `from`; second tap sets `to`; a third tap starts a new selection.
- A reversed selection (second tap earlier than the first) is swapped so `from <= to`.
- Tapping a single day and applying yields a one-day range (`from === to`).
- The selected span is highlighted continuously across each week row, with rounded
  caps on the start and end days.

**Isolation:** this component receives the day-count map and the current range as
props and emits a range via callback. It performs no fetching and holds no knowledge
of the feed, so it can be rendered and tested standalone.

---

## 3. Feed integration (`frontend/components/ideas/idea-feed.tsx`)

The Today/All toggle gains a third segment:

```
┌──────┬──────┬─────────────┐
│Today │ All  │ 📅 Mar 4–11 │
└──────┴──────┴─────────────┘
```

- Unset, the segment shows just the calendar glyph. Set, it shows the formatted span.
- Tapping it opens the sheet. Tapping it while already active reopens the sheet with
  the current range preselected for editing.
- Selecting `Today` or `All` clears the range.

**State ownership.** `range` lives in `home-client.tsx`, not in `IdeaFeed`, because
the parent is what decides which data source feeds the list. `IdeaFeed` receives
`range` and `onRangeChange` as props. Range mode is *derived* from `range !== null`
rather than stored as a third `ViewMode` value — this keeps a single source of truth
and makes it impossible for the toggle's highlight to disagree with the data on
screen.

Media-type filters and the existing date grouping are untouched and continue to
apply on top of whatever the current source is.

---

## 4. Data flow (`frontend/lib/hooks/use-ideas-range.ts`)

Range mode gets its **own hook**, separate from `useIdeas`. This is deliberate:
`useIdeas` writes a per-user localStorage cache used to paint the default feed on
cold open, and maintains an `olderPages` tail outside SWR so optimistic writes to
page 1 do not discard it. Routing range results through that machinery would
poison the cold-open cache with an arbitrary historical slice.

`useIdeasRange(range)`:

- Keyed on `["ideas-range", from, to]`, so each range is cached independently and
  switching back to a previously viewed range is instant.
- Returns the same `{ideas, isLoading, loadMore, hasMore, mutate}` surface that
  `IdeaFeed` already consumes, so the feed component does not care which hook it is
  being fed by.
- Does **not** write the localStorage feed cache.
- Paginates with the same cursor mechanism, passing `from`/`to` on every page request.
- Is disabled (`null` SWR key) when `range` is `null`, so no request is made in
  normal feed mode.

`home-client.tsx` selects which hook's output to pass into `IdeaFeed` based on
whether a range is active.

**Writes while a range is active.** Starring is the only write reachable from the
feed list itself. The idea being starred is one shown by the *range* hook, and it may
not exist in `useIdeas`' page 1 at all, so patching only `useIdeas` would leave the
visible row unchanged. Therefore:

- `useIdeasRange` exposes its own `starIdea`, optimistically patching its own SWR
  entry, mirroring the existing `useIdeas.starIdea` implementation.
- `IdeaFeed` calls whichever `onStar` its current source provided — no branching
  inside the component.
- `useIdeas`' entry is left alone while a range is active. It revalidates naturally
  on the next pull-to-refresh, and a stale `starred` flag on an off-screen cached
  row has no user-visible effect.

Capture (adding a new idea) stays bound to `useIdeas` unconditionally, since a new
idea is always "now" and belongs to the live feed rather than a historical range.
If a range is active when the user captures, the range selection is cleared and the
feed returns to `Today`, so the user sees the idea they just captured.

`fetchIdeas` in `lib/api.ts` gains optional `from`/`to` params, appended only when
present so existing callers produce byte-identical requests.

---

## 5. Testing

**Backend**

- Range boundaries are inclusive: an idea at `00:00:00` on `from` and one at
  `23:59:59` on `to` are both returned.
- An idea one second outside either boundary is excluded.
- Range combined with `before` paginates correctly and terminates: concatenating all
  pages equals the unpaginated range result, with no duplicates or gaps.
- `from` alone and `to` alone each behave as open-ended bounds.
- Malformed date → `400`. `from > to` → `400`. Unauthenticated → `401`.
- A range covering zero days returns `{ideas: [], next_before: null}`.
- Requests with neither param return exactly what they returned before this change.
- `day-counts` totals match `SELECT COUNT(*)` for the user, and omits zero-days.

**Frontend**

- Preset math: `Last 7 days` produces the correct inclusive 7-day span across a month
  boundary; `This month` starts on the 1st.
- Reversed selection swaps into `from <= to`.
- Single-day selection yields `from === to`.
- Density bucketing maps 0/2/6/40 to none/faint/medium/solid.
- Selecting `Today` or `All` clears the range.
- Month navigation clamps at the first and last day with data.
- The footer count equals the sum of day-counts within the pending selection.
- Starring a row while a range is active updates that row in place.
- Capturing while a range is active clears the range and returns the feed to `Today`.

---

## Open decisions already settled

- The range clears when switching to Today/All rather than persisting.
- Scope is the main feed only; search and starred are unaffected.
- Day-counts are fetched for all history in one request rather than per visible month.
