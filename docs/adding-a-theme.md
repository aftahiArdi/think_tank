# Adding a theme

A theme is finished when every part of the app feels like it, not just the
colours. Work through this list top to bottom; the tests at the end check most
of it for you.

## 1. Register it (TypeScript refuses a half-registered theme)

- `frontend/lib/types.ts`: add the name to `ThemeName`.
- `frontend/lib/themes.ts`: one entry in `THEMES`:
  - `label`, `group` (where it sits in the picker)
  - `bg`, `card`, `accent`: the swatch shown in the picker (hex)
  - `light: true` for a light theme (the tests check light themes are light, dark themes dark)
  - `art`: background picture under `public/themes/` (webp, at most ~300 KB), if any
  - `by: { name, url }`: credit the artist or source when the look comes from someone's work
  - `style`: one of the cursor and intro families in `lib/caret-styles.ts`:
    `soft` (plain), `glow` (glass, neon), `terminal` (block cursor, typed intro),
    `pixel` (stepped), `ink` (pen, art), `chalk`, `hard` (brutalist, offset shadow)
  - `pointer`: the mouse pointer look in `lib/pointer-images.ts`:
    `standard`, `slim`, `halo`, `pixel`, `analog`, `gilded`, `stripes`, `glass`, `angular` or `chalk`.
    A new look is a new case in `pointerSvg()`, at most 32×32, and must not lag
    (the OS draws it, so keep it a static image).

## 2. The stylesheet

Put the theme in its own file `frontend/app/themes-<name>.css` and add
`@import "./themes-<name>.css";` near the top of `app/globals.css`. Every
selector starts with `:root[data-theme="<name>"]`.

| Part | Hook | Notes |
|------|------|-------|
| Colours | `:root[data-theme="<name>"] { --background … }` | Every variable the original themes set: background, foreground, card, card-foreground, popover, popover-foreground, primary, primary-foreground, secondary, secondary-foreground, muted, muted-foreground, accent, accent-foreground, destructive, border, input, ring. Text must be at least 4.5:1 against what it sits on. |
| Font | `font-family` on `body` (and `button, input, textarea`) | Self-host fonts in `public/themes/fonts/`, credit them in `public/themes/LICENSES.md`. |
| Idea cards | `.tt-card` | Also `.tt-card p` if the text colour changes. |
| Panels | `.tt-panel` | Flashback, Rewind, threads. |
| Insets | `.tt-well` | The tab track and other sunken areas. |
| Capture box | `.tt-capture-input` | |
| Top bar | `header.tt-header` | Plus `html.tt-ios-app:root[data-theme="<name>"] .tt-header { background-color: … }`: the iPhone app paints the status bar from it, so give a solid colour. |
| App name | `.tt-title` | |
| Bottom bar | `.tt-glass` | |
| Selected tab | `.tt-thumb` (and `.tt-tab-pill`) | |
| Small buttons | `.tt-key` | |
| New-idea button | `nav button.tt-fab` | |
| New-idea sheet | `[role=dialog][aria-label="New idea"]` | |
| Rewind | `[aria-label="Rewind"]:not(button)`, `.tt-rewind-note` | |
| Banners | `.tt-banner` | |
| Intro | `#tt-intro` (optional) | The intro already uses the theme's background, art, font, colours and `style` motion. Add a rule only for a CSS background like Aero's sky. |

Things that are easy to get wrong:
- **Focus rings** must not draw on `.tt-bare-input` (the write view and Rewind
  reply are a blank page). Use `:focus-visible:not(.tt-bare-input)`.
- **Background art** sits behind text: keep it calm, darken or fade it where cards sit.
- **Light theme on iPhone**: check the status bar text stays readable.
- **No animation that never stops** in the background: phones pay for it.

## 3. Check it

From `frontend/`:

```bash
npm run test:themes          # registered, light/dark right, readable, has a font
npm run test:theme-coverage  # styles every part of the app
npm run test:caret && npm run test:pointers
npm run theme:coverage       # the table for every theme
npx tsc --noEmit -p . && npx eslint app lib components
```

Then look at it: the home screen, an idea, the new-idea sheet, Rewind, the
write view, Settings, the intro (clear `sessionStorage` key `tt-intro`), with a
phone-size and a desktop window. Type in the capture box to see the cursor and
smear. Older themes have known gaps listed in
`verify/theme-coverage-gaps.json`; that list may only shrink.
