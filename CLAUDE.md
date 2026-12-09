# Think Tank — Project Context

Personal idea/thought capture app. Built for Ardi — ADHD, minimum friction, speed above everything.

## What it is

A PWA (primarily iPhone) for capturing raw thoughts — text, images, sketches, video. No categories at capture time. Ideas are permanent — nothing gets deleted, it's a diary of day-to-day life. You come back later to triage/use ideas, separately from capturing them.

## Stack

```
iPhone PWA
  → Tailscale Funnel (https://ardi.tail351339.ts.net)
  → Next.js 16.2.1 frontend (Docker, port 3004)
  → Flask API backend (Docker, port 6000)
  → SQLite (data/notes.db) + uploads/
```

**Frontend:** Next.js App Router, React 19, TypeScript, Tailwind, shadcn/ui, SWR, Fuse.js, perfect-freehand (sketch pad ink), vaul (drawer), sonner (toasts)

**Backend:** Flask + Gunicorn (4 workers, 4 threads; shared counters in `shared_state.py`, cross-process locks in `locks.py`), SQLite, Vancouver timezone throughout

## Running the app

```bash
# In /home/ardi/Projects/think_tank
docker compose up -d

# Rebuild after frontend changes
docker compose build --no-cache nextjs && docker compose up -d --force-recreate nextjs

# Rebuild after backend changes
docker compose build --no-cache flask && docker compose up -d --force-recreate flask

# Logs
docker logs think_tank_frontend --tail=50
docker logs think_tank_api --tail=50
```

Frontend: http://localhost:3004 (also https://ardi.tail351339.ts.net via Tailscale Funnel)
API (inside Docker): http://flask:6000

## Auth flow

Two-layer system:

1. **Cookie auth** (server-side): `proxy.ts` middleware checks `think_tank_auth` cookie (HMAC-signed, 1-year TTL, sliding: any request with a cookie more than a day old gets a fresh one, so active users are never signed out). Unauthenticated → redirect to `/login`. Password set in `.env` as `THINK_TANK_PASSWORD`.

2. **Face ID lock** (client-side): `BiometricGate` in root layout wraps all pages. Uses WebAuthn to gate the app on each new PWA session. On success, sets `sessionStorage["tt-unlocked"] = "1"` — no server round trip. Clears when PWA is fully closed. The `/login` page also has a fallback password form via `PasswordGate`.

3. **Internal key** (Next.js → Flask): the proxy verifies the login cookie and sends `X-Internal-Key` together with the verified username. The only alternatives to the internal key are account-bound credentials for `POST /ideas`, `POST /upload`, and `POST /add_note`. See the README for provisioning.

The cookie is `v2.<username>.<expiry>.<hmac>` (`frontend/lib/auth-token.ts`). Pre-expiry cookies are upgraded in place until 2026-12-15, then rejected. Uploaded media is only served to the idea's owner, or to anyone signed in if the idea is on the shared feed.

Auth is skipped in middleware for: `/login`, `/api/auth/*`, `/api/flask/*`, `/manifest.json`, `/sw.js`, icons.

## Key files

```
app.py                          Flask API (all endpoints except music)
music.py                        Song downloads from YouTube Music / Spotify links
Dockerfile.api                  Flask Docker image
docker-compose.yml              Service definitions
healthcheck.py                  Service health checker

frontend/
  app/
    layout.tsx                  Root layout — BiometricGate, SWRConfig, service worker registration
    page.tsx                    Main app shell (tabs: Ideas, Search, Feed, Stats, Rewind; Starred is a filter on Ideas)
    login/page.tsx              Login page (Aurora bg + PasswordGate)
    ideas/[id]/page.tsx         Idea detail / edit page
    api/auth/route.ts           POST /api/auth — password login, sets cookie
    api/flask/[...path]/route.ts Proxy — forwards all /api/flask/* to Flask :6000
  components/
    auth/biometric-gate.tsx     WebAuthn Face ID lock (sessionStorage-based, no network)
    auth/biometric-toggle.tsx   Settings toggle to enable/disable Face ID
    auth/password-gate.tsx      Fallback password form on /login
    ideas/idea-feed.tsx         Main feed — Today/All toggle, media filters, pull-to-refresh
    ideas/idea-card.tsx         Individual idea card with GlowCard, linkify
    ideas/capture-sheet.tsx     Bottom sheet for capturing new ideas
    ideas/flashback.tsx         "On this day" random past idea surfacer (+ Wrapped banner, days 1–7)
    ideas/prompt-card.tsx       Reflection prompt above the capture box
    ideas/smear-caret.tsx       Cursor smear + themed text cursor for textareas (ported from collab-hub's editor)
    reflect/rewind.tsx          Rewind: full-screen swipe feed of old notes + "reply to past you" (Rewind tab)
    reflect/wrapped.tsx         Monthly Wrapped story slides
    reflect/thread.tsx          Thread inside an idea (nested replies, composer) + "in reply to" link
    stats/stats-view.tsx        Stats tab (weekly streak first, book milestones, …) from GET /stats/overview
    stats/charts.tsx            Writing bars (W/M/6M/Y), month calendar, mood trend (W…All), time-of-day/weekday bars
    ui/aurora.tsx               Canvas wave animation (login page background)
    ui/glow-card.tsx            Mouse-follow glow effect on cards (desktop only, no-op on iPhone)
  lib/
    api.ts                      All fetch calls to /api/flask/*
    hooks/use-ideas.ts          SWR hook — ideas with optimistic add/remove/patch
    hooks/use-search.ts         Text search (FTS5 via /ideas/search)
    biometric.ts                WebAuthn register/verify helpers
  proxy.ts                      Next.js middleware — cookie auth check
  public/sw.js                  Service worker — cache-first for /_next/static/* assets
```

## Data

- `data/notes.db` — SQLite (WAL mode). The whole `data/` directory is bind-mounted to `/app/data` (`DB_PATH`), so `-wal`/`-shm` are shared with the host; never mount the `.db` file alone, and back up with `sqlite3 ... ".backup"`, not `cp`. **Never delete. Never commit.**
- `uploads/` — media files, bind-mounted. Also never commit.
- Both are gitignored. If either appears in `git status`, `git rm --cached` it.

## SWR config

`revalidateOnFocus: false`, `revalidateOnReconnect: false`, `dedupingInterval: 10000` — set globally in `components/providers.tsx`. Exceptions, at the user's request (2026-12-06): the Ideas list (`use-ideas.ts`) and the shared Feed (`use-feed.ts`) also refresh when the app comes to the front and every 30 s while visible, so ideas added from outside the app (Shortcut, Claude/MCP) and posts others share appear without a reload. The Ideas refresh only refetches page 1 and stitches it on with `mergeFirstPage`. Keep other lists on manual refresh.

## Service worker

`public/sw.js` — cache-first for `/_next/static/*` (content-hashed, safe to cache forever) and icons/manifest. HTML pages are never cached (auth middleware must run server-side). Registered in `layout.tsx` via inline script.

## API conventions

All browser→Flask calls go through the Next.js proxy at `/api/flask/*`. Never call Flask directly from the browser. The proxy strips auth and forwards method/body/content-type.

Flask listens on the Docker network only. Shortcuts use the HTTPS frontend's scoped capture routes.

## Design principles

- **Speed first** — optimistic updates on every write, no loading spinners for captures
- **No friction at capture time** — don't add categories, tags, or structure
- **Nothing disappears** — ideas are permanent, no archive/dismiss/delete flows unless explicitly building a trash feature
- **Mobile-first** — designed for iPhone PWA, not desktop
- **Vancouver timezone** — all timestamps in `America/Vancouver`

## Performance notes (what's been done)

- BiometricGate: no artificial delay, no server round trip — sessionStorage local lock only
- SWR: background revalidation disabled — manual pull-to-refresh only
- Service worker: static JS/CSS cached on first load, served from disk after
- Password env var: read from `THINK_TANK_PASSWORD` in `.env` (was hardcoded "changeme" — now fixed)
- Next.js proxy body limit: `proxyClientMaxBodySize: "500mb"` in `next.config.ts` (Next.js 16 defaults to 10MB, which truncates video uploads)
- Stats are aggregated server-side (`/stats/overview`, ~7 KB) instead of shipping every note's text (~370 KB) to the phone
- Rewind, Wrapped and Stats are dynamic imports; prompts are a bundled JSON list (`lib/reflection-prompts.json`), no request

## Removed: local LLM features (2026-11-29)

Daily AI summaries (Recap tab + 11:59 PM auto job), Ollama embeddings / "related by meaning" search, and Whisper voice transcription were removed at the user's request. Their data stays: `daily_summaries` rows and the `ideas.embedding` column are untouched but nothing reads them. The Ollama container is gone; its model volume `think_tank_ollama_data` (~2.3 GB) and the `ollama/ollama` image (~9.9 GB) were left on disk. `/recap/<date>` is now a plain day page (stats, media, that day's notes).

## Reflection features

- `ideas.parent_id` (reply to an older note) and `ideas.prompt` (the prompt a note answers) — optional, added by `init_db`
- `GET /ideas/rewind`, `GET /ideas/<id>/thread`, `GET /stats/overview`, `GET /stats/wrapped?month=YYYY-MM` (tests: `test_reflection.py`)
- Weekly streak = consecutive Mon–Sun weeks with 3+ writing days (`WEEKLY_GOAL_DAYS`)
- `?capture=text&prompt=today` opens capture with a random prompt (for an iOS Shortcut). Prompts are a shuffle bag (`tt-prompts-shown` in localStorage): every prompt shows once before any repeats
- Rewind: one random "N months ago" note per first batch, rest random and shuffled; the client sends the last 300 cards it showed (`tt-rewind-recent`) as `exclude` on open, and starts over when that leaves nothing
- Prompts: `frontend/lib/reflection-prompts.json` (310: therapy methods, philosophy, fiction, and themes from Ardi's Goodreads shelf), each with `method` + `source`; optional `kind: "thought"` marks an idea to sit with rather than a question (shown with a 💡 label)

## Idea threads

Reddit-style follow-ups inside an idea, private to its owner, text only. A reply is an `ideas` row with `parent_id` and `in_thread = 1` (`POST /ideas {parent_id, thread: true}`, sent through the outbox). Thread replies are left out of the main feed (except tag filtering), day counts, Rewind, Flashback and random; search and Starred still find them. `GET /ideas/<id>/thread` returns the parent and all descendants as a flat list; `GET /ideas` adds `reply_count`. Every reply records location (`lib/capture-reply.ts`; a late GPS fix is filled in with `PUT /ideas/<id>/location`, which only fills blanks), respecting the "Attach location" setting; the thread view doesn't show it. Thread view: entries hang on a line below the idea, each headed by the gap since what it answers; the line or "Hide" folds a branch; composer sits at the end. Deleting a note moves its replies up to its parent, or into the feed if it had none. Rewind's "reply to past you" keeps `in_thread = 0`. Tests: `test_threads.py`.

## Time capsules and notifications

- `capsules` table: sealed text (never returned by any endpoint) + `unlock_on`. `open_due_capsules()` turns due ones into ordinary notes dated when written (prompt line "📬 Time capsule, sealed …"); runs on `GET /capsules`, the first Rewind batch, and the notifier. Unread opened capsules lead Rewind (`capsule_id` on the item; client POSTs `/capsules/<id>/seen`) and show a banner on home.
- Push via ntfy: `notify_settings` (per-user random topic, `remind`, optional `remind_hour` 0-23 Vancouver, NULL = usual hour; set via "Nudge time" in Settings or `POST /notify/settings {remind_hour}`). `notify.py` runs from host cron every 10 min (`docker exec think_tank_api python notify.py`, log `notify.log`): capsule-opened pings, plus one daily nudge at `remind_hour` (else the user's most common writing hour) if nothing was written. Messages never include note text. `NTFY_URL` (default https://ntfy.sh) / `APP_URL` env vars. Tests: `test_capsules.py`.

## Known tech debt / future work

See `docs/future-features.md` for planned features (soft delete/trash, activity heatmap stats).

- `GlowCard` adds mouse-only hover effects to every idea card — no-op on iPhone but adds DOM overhead
- No virtual list in feed — `react-window` is installed but unused; "All" tab renders every idea
- Images in idea cards not lazy-loaded (`loading="lazy"` missing)
- Flask proxy in Next.js adds a network hop — could be bypassed for API calls if needed

## Music, files and saving to device (2026-12-04)

- **Song downloads** (`music.py`): YouTube and Spotify track links offer **MP3** by default and **M4A** as a second choice before importing. Spotify links are matched to YouTube Music by spotDL. Each note has one playable row per linked song, preferring MP3 if an older note has both formats. Save MP3 exports an existing M4A via FFmpeg without creating another attachment. Files over 500 MB are skipped.
- **Playlists** (`music_playlists.py`): YouTube, YouTube Music, and Spotify playlist links show a track picker on the note. Playlist metadata is loaded on demand, cached for one hour, and capped at the first 100 entries. Each selected track uses the existing song downloader and daily limit. A track must come from a playlist linked in the caller's own note.
- **Playlist batches**: Download all reserves the remaining daily slots in one SQLite transaction and processes the tracks one at a time as MP3. It refuses playlists over 30 tracks, even when some tracks are already saved. Save all streams one MP3 ZIP after every track is available. Library opens a playlist view that plays saved tracks in playlist order. Playlist and track artwork is served through authenticated app routes.
- **Remove download** removes the linked song's stored audio and artwork from the owner's note. The note, link, remaining attachments, and recorded download count stay in place.
  - `GET /ideas/<id>/music` returns `{enabled, tracks, left_today, daily_limit}`; `POST /ideas/<id>/music {key}` returns 202 downloading, 200 ready, 403, 400, 404 or 429.
  - Job state is in the `music_jobs` table (created on first use; safe with several workers and across restarts; a job silent for 180 s is retried).
  - The limit is 30 downloads per person per Vancouver day. Failed downloads do not count.
  - **From the feed** (2026-12-06): anyone who can see a shared post (same circle: members or guests) can download its song links on the feed post page. The song is attached to that post (stored in the author's `uploads/<author>/`), counts against the downloader's daily limit, and only the author can remove it (`can_remove` in `GET /ideas/<id>/music`). Playlists on shared posts work the same way.
  - Who may download: the `MUSIC_USERS` env var, a list of usernames, `@members` (every full member, i.e. not an open-signup guest) and/or `@everyone` (guests too). docker-compose default `@everyone` since 2026-12-07 (was `@members`); override in `.env`, empty switches it off. Everyone has the same 30/day limit.
  - Image needs FFmpeg (static, `mwader/static-ffmpeg`) and Deno (yt-dlp's YouTube JS runtime). The image grew from about 416 MB to about 995 MB. yt-dlp breaks when YouTube changes: rebuild with `--no-cache` to pick up a new release.
  - spotDL uses shared Spotify credentials it fetches at runtime. This is unofficial and against Spotify's terms, and may stop working without notice.
  - Tests: `test_music.py`.
- **Player**: `frontend/lib/player.ts` keeps one `<audio>` element outside React, so playback continues across screens and on the iPhone lock screen (Media Session: play/pause, ±15 s, scrub, previous/next within a note). `components/music/player-bar.tsx` has the mini bar and the full-screen sheet; progress is drawn with requestAnimationFrame, not React state.
- **Documents**: PDF, Markdown, text, Office/iWork, CSV, JSON, EPUB, ZIP and 7z (`DOCUMENT_EXTS` in `app.py` and `frontend/lib/media.ts`, kept in sync) are stored with `media_type = 'file'`. They are only ever served as downloads (`Content-Disposition: attachment`, `application/octet-stream`, `nosniff`), never rendered in the app.
- **Save to device**: `lib/save-to-device.ts` uses the share sheet (`navigator.share({files})`) on iPhone ("Save to Files" / "Save Image"), or a normal download elsewhere. Every photo, video, song and file has a Save button; notes with more than one attachment also get "Save all".
- **Uploads keep full quality**: photos and videos are uploaded byte for byte (the server makes the 240/1080 px thumbnails the feed shows). Only a video over the 500 MB upload limit is shrunk on the phone (`COMPRESS_OVER` in `lib/utils/video.ts`). HEIC is still converted to JPEG for display, with the original HEIC kept on disk next to it. Float WAVs (a common DAW export; Safari can't play them) are rewritten as 16-bit PCM under the same name by `wav_fix.py`, with the original kept beside it as `<name>.float.wav` (never served). Tests: `test_wav_upload.py`. Profile photos are still shrunk.
- **Covers and colours**: at download, `music.py` copies the cover (YouTube maxres/hq thumbnail with letterbox bars trimmed, or the Spotify cover) into `uploads/.covers/<song filename>.jpg` as a 600 px square, and stores its 4 main colours in `music_jobs.palette`. Served by `GET /music/cover/<song filename>` with the song's own access rule, so the app never loads covers from Google or Spotify. Older songs are backfilled the first time their note's music is listed. The full player's backdrop (`Ambient` in `player-bar.tsx`, `.tt-glow` in `globals.css`) is those colours as radial-gradient layers moved only by `transform`, so the GPU composites them and nothing is re-blurred per frame; they stay still under Reduce Motion. Songs without a cover use colours from their title.
- **Swipe-to-close** (full player): follows the finger once per frame, closes past 25% of the screen or on a downward flick (> 0.3 px/ms over the last 100 ms), and settles on `pointercancel` (iOS cancels touches it decides are scrolls; `touch-action: none` makes that rare).
- Helpers in `frontend/lib/media.ts` have tests: `cd frontend && npm run test:media`.
- Rollback images: `think_tank-flask:pre-music-20261204` and `think_tank-nextjs:pre-music-20261204`. Database backup: `notes.db.bak-20261204-pre-music`.

## Search: Links filter, and theme fonts

- `links.py` is the one rule for "this note has a link", mirroring the frontend's `URL_REGEX` in `idea-card.tsx` (lowercase http(s) only, trailing punctuation trimmed): `extract_links`, `has_link`, `link_kind` (youtube / spotify / link, exact hosts) and `link_sql(alias)` (a parameter-free GLOB fragment). Used by Search and the Library tab (`library.py`). Tests: `test_links.py`, `test_links_filter.py`.
- `GET /ideas?links=1` and `GET /ideas/search?...&links=1` return only notes with links; combinable with `q` and `tag_id`; thread replies are included, as with tags. Search shows a Links chip at the start of the tag row (`components/search/links-chip.tsx`, `leading` prop on `TagChips`); browsing pages newest-first with "Show more".
- Period fonts for newer themes, in `app/themes-artists.css` (files in `public/themes/fonts/`, OFL, listed in `public/themes/LICENSES.md`): Goudy Bookletter 1911 (Marigold, Willow), Fraktur headings + EB Garamond (Dürer's Sky), Old Standard (Haeckel), Selawik (Aero, Aero Pool), Cabin Sketch headings (Blackboard). Lilies and Retroism keep theirs on purpose. Second pass (2026-12-05, end of `app/themes.css`): every other theme got one too (Newsreader, Sora, Mona Sans, Victor Mono, JetBrains Mono, IBM Plex Mono, Literata, Alegreya, Chakra Petch, Barlow Semi Condensed, Archivo + Anton, EB Garamond, Jost, Patrick Hand, Pixelify Sans); only Minimal Dark stays on the system font, as the house look.
- Player state lives on `globalThis.__ttPlayer` (`lib/player.ts`), so if a deploy leaves an open app running two copies of the module, the bar and the song still share one player.
- `lib/audio-resume.ts` is shared by the song player and voice memo player. It stores each audio file's position per account in the current browser or installed PWA and clears the position when playback finishes.

## Upload and page security

- Photos, video and audio must have an extension listed in `MEDIA_TYPES` (`app.py`) for their kind; SVG, HTML and scripts are refused. `_send_upload` serves media with the type from that table, never the uploader's or one guessed from the name; anything else (including older files) goes out as an `application/octet-stream` attachment. `/uploads/*` responses also carry `nosniff` and a sandbox CSP. Tests: `test_upload_types.py`.
- `next.config.ts` sends `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`, HSTS, a narrow `Permissions-Policy` and COOP on every response, and hides `X-Powered-By`. There is no page-wide Content-Security-Policy (it would clash with the uploads' sandbox CSP, and Next's inline scripts would need nonces).

## Offline capture (outbox)

Text captures never go straight to the network. `lib/outbox-store.ts` writes each one to localStorage first, shows it in the feed as a "waiting to sync" row, and sends it when the server is reachable (on capture, on `online`, when the app becomes visible, and every 20 s while anything is queued). Each capture carries a `client_id`; `POST /ideas` stores a `(user, client_id)` at most once (unique index), so retries can't duplicate, and `captured_at` keeps the real capture time for ideas written offline. Callers that send no `client_id` (MCP gateway, scripts) are unaffected.

`public/sw.js` caches the HTML for `/` plus every JS/CSS chunk it references, and serves that shell only when the network fails or stalls (>4 s), so the PWA opens offline. Media captures (photo/video/voice) still need a connection.

## State machines and verification

State logic lives in pure functions so it can be model-checked: every reachable state is explored and invariants are checked in each (complete search, not sampled tests).

- `frontend/lib/machines/recorder.ts`, `outbox.ts` → `cd frontend && npm run verify`

When changing one of these machines, change the reducer, then re-run its checker. Components only dispatch events and perform the side effects the reducer allows.

## Personal reliability experiments

Start with the [ranked handoff](docs/superpowers/plans/2026-12-05-personal-reliability-handoff.md). The [synthetic lab](bench/personal-lab/README.md) includes repeatable tests and the measurements behind the storage and scaling decisions.

## Adding a theme

Follow `docs/adding-a-theme.md` (also the project skill `add-theme`). Each theme's
entry in `frontend/lib/themes.ts` carries its `style` (cursor, smear and intro
motion) and `pointer` (mouse pointer look). `npm run test:theme-coverage` fails if a
theme skips part of the app; older themes' known gaps are in
`frontend/verify/theme-coverage-gaps.json`, which may only shrink.

## Themed intro (2026-12-07)

The opening intro (`#tt-intro`, plain HTML/CSS in `app/layout.tsx` and `globals.css`)
uses the theme's background, art and font, with a motion per `style` family. The head
script sets `data-tt-style` and `--tt-intro-art` from `THEMES` before paint. In the
iPhone home-screen app it blooms from the fixed dark launch image.

The typed-out styles (terminal, ink, chalk) step with `steps(n, jump-start)` and finish by
~0.6 s, so the last letter is on screen while typing and well before the fade at 0.95 s.
With `steps(n, end)` the final "k" only appeared as the frozen last frame (fixed 2026-12-07).

## Aero aquarium (2026-12-07)

Aero Pool has fish and bubbles behind the content (light Aero hides the fish and shows only 7 big glossy soap bubbles floating up, `tt-aq-float`; fish are pale aqua at night): `.tt-aquarium` in
`app/layout.tsx` (4 fish, 7 rising bubbles, 2 mouth bubbles per fish), styled at the end of
`app/themes-diinki.css`, fish SVGs in `public/themes/aero/`. `display:none` in every other
theme (no animations run) and under Reduce Motion. Only `transform`/`opacity` animate; fish
and bubbles stay out of the header and nav bands so the blurred glass isn't re-blurred.
Keyframes are prefixed `tt-aq-` (a bare `tt-rise` already exists in `globals.css`).

## Themed cursors (2026-12-07)

Each theme has a text-cursor + smear style and its own mouse pointers. Settings → **Themed cursor** (per device, `localStorage["tt-themed-caret"] = "0"` means off) brings back the plain cursor, the original smear and the system pointers.

- `frontend/lib/caret-styles.ts`: 7 styles (soft, glow, terminal, pixel, ink, chalk, hard) and `THEME_CARET`, typed `Record<ThemeName, …>` so a new theme must be given one. Tests: `npm run test:caret`.
- `components/ideas/smear-caret.tsx`: trail per style; on a mouse/trackpad device the native caret is hidden (`caret-color: transparent`) and `.tt-caret` is drawn in the same frame as the edit, blinking in CSS (`globals.css`). On touch the native caret stays, in the accent colour.
- `frontend/lib/pointer-images.ts` + `components/theme/cursor-themer.tsx`: arrow / hand / I-beam per theme (`THEME_POINTER`: standard, slim, halo, pixel, analog, gilded, stripes, glass, angular, chalk), SVG rasterised to PNG 1x/2x on theme change and set as `--tt-cur-*` on `<html data-tt-cursor>`. The OS draws them, so no lag. Drawn here: diinki's theme repos ship no pointer sets. Tests: `npm run test:pointers`.
- Aero was redone on 2026-12-07 as a bright, light Frutiger Aero theme (Vista/Wii): the sky is pure CSS (`--aero-sky` in `app/themes-diinki.css`, also behind Rewind), no photo; frosted cards without backdrop blur; glossy Vista-blue buttons. Aero Pool is its night twin (`--aero-pool-sky`, smoked glass, glossy aqua). `public/themes/aero-aquarium.webp` and `aero-pool.webp` are no longer used by any theme.
