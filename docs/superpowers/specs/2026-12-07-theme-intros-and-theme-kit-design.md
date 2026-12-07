# Themed intros + a theme kit for adding themes

**Why:** Ardi wants the opening intro to carry each theme's vibe, and wants adding
a theme in future to be easy but complete: every surface that makes a theme feel
finished gets done, not just the colours.

## Themed intro (agreed: "theme look plus a motion per style family", all themes)
- Still plain HTML/CSS before any app code, once per launch, ~1.35 s total.
- Look: the theme's own background (its art if it has one, Aero's CSS sky),
  font and colours.
- Motion by the theme's style family (the same 7 as the cursor):
  soft = today's grow and fade; glow = a light sheen sweeps across, name glows;
  terminal = name typed out with a blinking block; pixel = icon and name step in;
  ink = name written in by a moving nib; chalk = scratchy stepped reveal;
  hard = everything snaps in with a hard offset shadow, hard cut out.
- iPhone home-screen app: starts as the dark launch image (fixed by iOS, can't
  follow the theme), then blooms into the theme, so the hand-over stays invisible.
- The head script already sets `data-theme`; it also sets `data-tt-style` and the
  art URL from a map rendered from `THEMES`, so no flash.
- Reduced motion: no motion, themed still frame.

## Theme kit (Claude's call on the how; Ardi: "easy system for yourself … attentive to detail")
- One entry per theme in `lib/themes.ts` carries everything that isn't CSS:
  colours for previews, `light`, art, credit, and now `style` (cursor + intro
  family) and `pointer` (pointer look). Required fields, so TypeScript refuses a
  half-added theme. `THEME_CARET` / `THEME_POINTER` are derived from it.
- `verify/test-themes.ts` reads `light` from `THEMES` (no hand-kept lists).
- A checklist `docs/adding-a-theme.md` lists every surface with the class hook to
  style, and a project skill `.claude/skills/add-theme/` points future sessions to it.
- `verify/theme-coverage.ts` (`npm run theme:coverage`) prints, per theme, which
  surfaces its CSS styles (cards, header, bottom bar, new-idea button and sheet,
  Rewind, iPhone header, font, intro extras). A test fails if a theme added after
  today misses any; existing themes are listed as known gaps (no 44-theme backfill
  now — offered separately).

## Approaches
1. Kit in `THEMES` + checklist + coverage ratchet (chosen): one place to edit,
   enforced by types/tests, no rewrite of existing CSS.
2. Move every theme to its own CSS file generated from a JSON spec: cleanest long
   term but rewrites ~3,000 lines of hand-tuned CSS; high risk of regressions.
3. Checklist doc only: cheapest, but nothing stops a half-finished theme.
