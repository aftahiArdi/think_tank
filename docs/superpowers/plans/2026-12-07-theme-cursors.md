# Themed Cursors Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each theme gets its own text cursor + smear style and subtly tinted mouse pointers, with a Settings switch back to today's cursor.

**Architecture:** One pure module (`lib/caret-styles.ts`) maps every theme to one of 7 styles and holds the toggle. The smear component reads the style from `<html data-theme>`; a small `CursorThemer` component mounted in the root layout generates the three pointer images per theme and sets them as CSS variables.

**Tech Stack:** Next.js 16 / React 19 / TypeScript, canvas 2D, CSS `cursor: url()` + `image-set()`, node:test via `tsc` (existing `verify/` pattern).

**Spec:** `docs/superpowers/specs/2026-12-07-theme-cursors-design.md`

## Global Constraints
- Toggle key `tt-themed-caret` in localStorage; absent = on; `"0"` = off. Off = native caret in text colour, today's smear, system pointers.
- Custom drawn resting caret and pointers only when `matchMedia("(pointer: fine)")`; touch keeps the native caret (accent-coloured) with the styled smear.
- Pointers ≤ 32×32 CSS px; standard shapes; fill = accent, outline = theme `bg`.
- `step()` defaults unchanged (existing `test:smear` must still pass).
- Reduced motion: no smear (as today); the resting caret doesn't blink.

## Review Focus
- Selecting text: the drawn caret must hide while a selection exists, and the native selection stays visible.
- Typing fast / holding an arrow key: drawn caret must sit at the new spot in the same frame (no lag).
- Theme switch while the textarea is focused: caret, smear and pointers change at once.
- Toggle off mid-session: native caret back immediately (no transparent caret left behind).
- Light themes (soft-neutral, nier-beige, haeckel, lilies, retroism, brutalist, neumorphic): caret and pointer outline must contrast.

---

### Task 1: Styles table and toggle

**Files:** Create `frontend/lib/caret-styles.ts`, `frontend/verify/test-caret-styles.ts`; modify `frontend/package.json` (script `test:caret`).

**Interfaces — Produces:**
- `type CaretStyleId = "soft" | "glow" | "terminal" | "pixel" | "ink" | "chalk" | "hard"`
- `interface CaretStyle { caret: "bar" | "block"; width: number; blink: "smooth" | "hard" | "none"; glow: number; trail: "fade" | "pixel" | "taper" | "chalk" | "scan" | "cut"; head: number; tail: number; maxTrail: number; pointer: "standard" | "pixel" | "slim" | "halo" }`
- `CARET_STYLES: Record<CaretStyleId, CaretStyle>`, `THEME_CARET: Record<ThemeName, CaretStyleId>` (mapping from the spec table)
- `caretFor(theme: string | null): { style: CaretStyle; id: CaretStyleId; accent: string; bg: string } | null` (null for unknown theme)
- `themedCaretEnabled(): boolean`, `setThemedCaretEnabled(on: boolean): void` (dispatches `window` event `"tt-caret-change"`)

- [ ] Test: every `THEMES[].name` has an entry in `THEME_CARET`; `caretFor("forest")!.accent === "#4ade80"`; `caretFor("nope") === null`; every style's `head > tail > 0`, `maxTrail > 0`.
- [ ] Implement; run `npm run test:caret` → pass. Commit.

### Task 2: Tunable springs

**Files:** Modify `frontend/lib/utils/smear.ts`, `frontend/verify/test-smear.ts`.

**Interfaces — Produces:** `step(corners, target, ms, tune?: { head?: number; tail?: number; maxTrail?: number }): boolean`.

- [ ] Test: with `{ head: 90, tail: 40, maxTrail: 60 }` a jump of 1500 px never stretches beyond 62 px and lands within 300 ms; existing tests unchanged.
- [ ] Implement; `npm run test:smear` → pass. Commit.

### Task 3: Styled smear + drawn caret

**Files:** Modify `frontend/components/ideas/smear-caret.tsx`; add CSS (blink keyframes, `.tt-caret`) to `frontend/app/globals.css`.

**Interfaces — Consumes:** Task 1 `caretFor`, `themedCaretEnabled`, `"tt-caret-change"`; Task 2 `step(..., tune)`.

- [ ] Re-read style on mount, on `data-theme` change (MutationObserver on `<html>`), and on `"tt-caret-change"`.
- [ ] Trail drawing per `trail`: fade (today), pixel (corners snapped to 3 px, 4 stepped alpha stops), taper (two corners furthest from the caret pulled 70% toward each other), chalk (extra `destination-in` pass with a cached 64×64 random-alpha pattern), scan (extra pass with 1-px lines every 3 px at 55% alpha), cut (solid then a hard cut at 40%). `glow > 0` → `shadowBlur = glow`, `shadowColor = fill`.
- [ ] Fine pointer + enabled: render a sibling `<div class="tt-caret">` positioned at the caret box in `retarget` (same frame), width = style width (block = 0.6em), accent background, `box-shadow` for glow, blink animation by style, restarted on every move; textarea gets `caret-color: transparent` only while this is shown; hidden on blur or selection.
- [ ] Touch + enabled: textarea `caret-color` = accent. Disabled: no inline caret-color, fill from text colour, default springs (exactly today).
- [ ] Verify `npx tsc --noEmit` clean; `npm run build` passes. Commit.

### Task 4: Themed pointers

**Files:** Create `frontend/lib/pointer-images.ts`, `frontend/components/theme/cursor-themer.tsx`; modify `frontend/app/layout.tsx` (mount), `frontend/app/globals.css` (rules).

**Interfaces — Produces:** `pointerCss(kind: "arrow" | "hand" | "text", look: CaretStyle["pointer"], fill: string, outline: string): string` returning a full CSS `cursor` value: `url(<1x png>) hx hy, <fallback>` — fallback `default` / `pointer` / `text`, and for browsers with `image-set` support a second variable built with `image-set(url(1x) 1x, url(2x) 2x)`.

- [ ] Draw with `Path2D` on a canvas at 1x and 2x (arrow hotspot 1,1; hand hotspot at fingertip; I-beam hotspot centre), `toDataURL("image/png")`.
- [ ] `CursorThemer` sets `--tt-cur-arrow`, `--tt-cur-hand`, `--tt-cur-text` on `<html>` and `data-tt-cursor` when enabled and fine pointer; removes them otherwise; follows theme and toggle changes.
- [ ] CSS under `@media (pointer: fine)` and `html[data-tt-cursor]`: `html`/body → arrow; `a[href], button:not(:disabled), [role=button], label, summary, select, .cursor-pointer` → hand; `textarea, input:not([type=checkbox],[type=radio],[type=range],[type=button],[type=submit]), [contenteditable=true]` → text.
- [ ] Render the three pointers for 4 themes (light and dark) to PNG and look at them. Commit.

### Task 5: Settings switch

**Files:** Create `frontend/components/settings/caret-toggle.tsx` (copy `LocationToggle` look, icon `TextCursor`, label "Themed cursor"); modify `settings-dialog.tsx` (after `LocationToggle`).

- [ ] Toggling calls `setThemedCaretEnabled`; caret and pointers update without reload. `npm run build` passes. Commit.

### Task 6: Release
- [ ] Update project `CLAUDE.md` (short section). Build release images from the branch commit, deploy with `think_tank-releases/deploy-release.sh <rev>` after the user OKs, check the live page.
