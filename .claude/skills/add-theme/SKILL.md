---
name: add-theme
description: Use when adding a new Think Tank theme or restyling an existing one (colours, art, font, cursor, pointer, intro). Covers every surface a theme must style and the tests that check it.
---

# Adding or restyling a Think Tank theme

Follow `docs/adding-a-theme.md` from top to bottom. It lists every part of the
app a theme styles, the CSS hook for each, the fields in `frontend/lib/themes.ts`
(style and pointer drive the cursor, smear, pointer and intro), and the commands
that must pass.

Before calling it done:
- `npm run test:themes`, `test:theme-coverage`, `test:caret`, `test:pointers`, tsc and eslint pass.
- You looked at it in a browser at phone and desktop size, including the intro.
- Deploy through the release script, never `docker compose build` in the main folder (see CLAUDE.md).
