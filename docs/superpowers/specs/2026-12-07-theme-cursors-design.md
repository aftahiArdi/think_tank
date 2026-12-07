# Themed cursors and smears

**Why:** the text cursor and its smear are the same for every theme (text colour,
one look). Ardi wants each theme's cursor to match its colour and its vibe, with
an easy way back to today's cursor if a style looks bad.

## Agreed
- Every theme's cursor and smear take the theme's accent colour (`THEMES[].accent`
  in `lib/themes.ts`).
- A small set of styles shared by themes that feel alike, not 44 one-offs. Each
  style is a matching resting cursor + smear.
- Desktop (fine pointer): the native caret is hidden and the styled cursor is drawn.
  Touch (iPhone): the native caret stays (iOS owns handles/magnifier), coloured with
  the accent; the smear is styled.
- A **Themed cursor** switch in Settings, on by default. Off = exactly today's
  cursor and smear (native caret, text colour, current trail). Stored per device
  in `localStorage` (`tt-themed-caret`), applied live.
- Must not lag typing: the cursor moves in the same frame as the edit; idle blink
  is CSS only, no per-frame drawing.

## Approaches considered
1. Shared styles mapped to themes (chosen): fits each theme, about a day.
2. One-off smear per theme: 44 designs, most near-duplicates.
3. Colour plus speed/length dials: cheapest, but every theme feels the same.

## Styles (Claude's call on the mapping, easy to change in one table)
| Style | Cursor | Smear | Themes |
|---|---|---|---|
| soft | 2px bar, smooth blink | today's trail in accent | minimal-dark, soft-neutral, midnight, warm-charcoal, nord, forest, moonlight, catppuccin, gruvbox, dracula, neumorphic, snow-leopard, ios-6 |
| glow | 2.5px bar with halo | longer, slower glowing trail | glass-modern, aero, aero-pool, psychedelia, void, neumorphic-dark |
| terminal | block, hard blink, phosphor glow | wide trail with scanlines | retro, eva, retroism-dark, cassette, tactical |
| pixel | 4px bar on a pixel grid, stepped blink | snapped, stepped fade | balatro, retroism |
| ink | 1.5px bar, gentle blink | tapered stroke, like a pen | marigold, willow, durer, haeckel, aivazovsky, lilies, antiquity, retrofuture, nier-beige |
| chalk | 2.5px bar | speckled, dusty trail | blackboard |
| hard | 3px bar, no blink fade | fast, solid trail with a hard cut | brutalist, braun, te, runner, phantom, industrial, odyssey, lookout |

## Shape of the change
- `lib/caret-styles.ts` (pure): style definitions, theme → style table typed as
  `Record<ThemeName, StyleId>` so a new theme can't be forgotten, and the toggle
  getter/setter.
- `lib/utils/smear.ts`: `step()` takes optional spring speeds and trail length;
  defaults unchanged.
- `components/ideas/smear-caret.tsx`: reads the theme from `<html data-theme>`
  and the toggle; draws the trail per style; on desktop renders a resting cursor
  element (CSS blink) and hides the native caret while the textarea is focused
  with no selection.
- Settings dialog: the switch, next to the location toggle.
- Tests: every theme has a style; defaults of `step()` unchanged; tuned springs
  still land and respect the trail cap.

## Mouse pointers (added 2026-12-07)
Ardi: "seamless with the user's actual desktop cursor, no lag", "nice subtle
change, nothing too crazy", per theme.
- Native CSS cursors only (`cursor: url(...)`), so the OS draws them: zero lag.
  No JS-drawn follower.
- Three pointers per theme: arrow, pointing hand (links/buttons), text I-beam.
  Standard shapes, filled with the theme accent and outlined in a contrasting
  colour (the theme's background), ≤ 32×32 CSS px, with a 2x image for sharp
  screens.
- Light style hints only (Claude's call): pixel themes get a stepped arrow edge,
  glow themes a faint accent halo, ink themes a slimmer arrow. Others: standard.
- Generated in the browser from the accent when the theme changes (no image
  files per theme). Only with a fine pointer (mouse/trackpad); iPhone unchanged.
- The same **Themed cursor** switch turns pointers off too (back to system).

## Left to the builder
Exact sizes, blink timings and glow strengths, tuned by eye.
