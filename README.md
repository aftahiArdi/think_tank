# Think Tank

Personal idea capture app with minimum friction, where speed is the priority. Capture raw thoughts (text, images, sketches, video, voice) from an iPhone. Come back later to search, star, and share.

## Architecture

```
iPhone PWA (Tailscale Funnel)
  → Next.js 16 frontend       :3004   App shell, auth, API proxy
  → Flask / Gunicorn API      :6000   All data endpoints
  → SQLite (notes.db)                 Single-file database (WAL mode)
  → uploads/                          Media files, per-user subdirectories
```

Both services run as Docker containers via Docker Compose.

## Stack

**Frontend:** Next.js 16 App Router · React 19 · TypeScript · Tailwind · shadcn/ui · SWR · Framer Motion · Vaul · Sonner

**Backend:** Flask · Gunicorn (1 worker, 8 threads) · SQLite WAL · Vancouver timezone throughout

## Features

### Capture
- Text, image, video, voice memo, and freehand sketch
- Bottom sheet with zero friction: nothing has to be categorised at capture time (tags are optional)
- Offline outbox: text captures are written to the device first and sent when the network allows, without duplicates
- Optimistic updates: text ideas appear instantly, media uploads in background
- Drag and drop images or video onto the page; HEIC photos are converted to JPEG on the server
- Mic stream kept alive within a session, so no repeated permission prompts
- `?capture=text|sketch|voice` opens straight into capture (for iOS Shortcuts); add `&prompt=today` to start from a reflection prompt

### Ideas feed
- Chronological, grouped by day
- Filter by media type: All · Images · Video · Voice · Sketches
- Pull-to-refresh, starred filter, "Flashback" (on this day in past years)
- Full-text search (SQLite FTS5), filterable by tag

### Reflection
- **Rewind:** full-screen swipe feed of old notes, with "reply to past you" threads
- **Reflection prompts:** a bundled list shown above the capture box; each appears once before any repeats
- **Monthly Wrapped:** story slides summarising the previous month
- **Time capsules:** sealed notes that stay unreadable until their unlock date

### Notifications
- Push through [ntfy](https://ntfy.sh): a ping when a capsule opens, plus a daily nudge if nothing has been written
- Enabled per user in Settings, with an optional nudge hour; messages never include note text

### Link previews
- YouTube URLs → rich preview card via YouTube oEmbed (thumbnail, title, channel)
- All other URLs → preview card via microlink.io (og:title, og:description, og:image)
- SWR-cached for 1 hour per URL

### Shared feed
- Share any idea to a shared feed visible to all users
- Other users can star shared ideas — appear in their Starred tab with author avatar
- Feed grouped by day, tap any post to open full detail page
- Unshare your own posts

### Multi-user
- Username + password login, HMAC-signed cookie (1-year sliding TTL), failed logins rate-limited
- WebAuthn Face ID lock (sessionStorage, no server round trip)
- Per-user upload directories (`uploads/<username>/`)
- Avatar upload in settings

### Mood tracking
- Daily check-in button in the header — fluid pointer-driven slider with interpolated color and haptic ticks
- Mood trend chart in Stats, from one week to all time
- Each check-in optionally has a label, cause, and linked idea
- Stored server-side per-user via `/moods` CRUD endpoints

### Location
- GPS coordinates auto-attached to every idea on save (opt-out toggle in Settings)
- Nominatim reverse-geocodes coords to a place name in a background thread — capture POST stays fast
- Location pill on feed cards and a full location card on the idea detail page; tap opens Apple Maps

### Stats
- Weekly writing streak (Monday to Sunday weeks with 3+ writing days) and book-length milestones
- Writing bars (week to year), month calendar, mood trend, time-of-day and weekday charts
- Aggregated on the server (`/stats/overview`) so note text isn't shipped to the phone

### Themes
8 built-in themes: Minimal Dark · Soft Neutral · Glass Modern · Midnight · Moonlight · Warm Charcoal · Nord · Forest

### Native iOS feel
- View Transitions API for smooth page slides (iOS 18+ Safari)
- No tap highlight flash, no 300ms delay on buttons/links
- Press-to-scale on cards, antialiased fonts

## Auth flow

1. **Cookie auth:** `proxy.ts` checks the `think_tank_auth` HMAC cookie. The `/api/flask` and `/api/whoami` handlers verify it again themselves. Unauthenticated page requests go to `/login`; API requests get a 401. The cookie lasts a year and is renewed with use.
2. **Device token:** a second signed token kept in app storage, exchanged for fresh cookies if iOS drops them.
3. **Internal API key:** Flask runs inside the Docker network. The Next.js API verifies the login cookie before forwarding a user identity with `INTERNAL_API_KEY`. Capture clients use their own account-bound credential.
4. **Face ID lock:** `BiometricGate` wraps all pages and uses WebAuthn. Unlocked state lives in `sessionStorage` only and clears when the PWA is closed.

### Shortcuts and other capture clients

Issue a separate credential per device or integration:

```bash
docker compose exec flask python capture_credentials.py issue YOUR_USERNAME "iPhone Shortcut"
```

Use the printed `Authorization: Bearer …` value as the request header in the client. Point the client at your Think Tank HTTPS origin with `POST /api/flask/ideas` for JSON with a `content` field, or `POST /api/flask/upload` for multipart `idea_id` and `file` fields. The older JSON capture format also works at `POST /api/flask/add_note`. The credential selects the account and can only create notes or attach files to that account's notes. Replace any previous `:6000` URLs in existing clients when deploying.

Keep the printed token private and save the credential ID for revocation. To revoke it, run `docker compose exec flask python capture_credentials.py revoke CREDENTIAL_ID`. The legacy shared to-do endpoints are available only to trusted internal services.

## Sign in with Google (optional)

1. In Google Cloud Console, set up the Google Auth Platform (audience External, published) and create a **Web application** OAuth client.
2. Add the redirect URI `<PUBLIC_URL>/api/auth/google/callback`.
3. Set `PUBLIC_URL`, `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env`, then `docker compose up -d`.

Existing users sign in with their password and choose **Settings → Connect your Google account**. Accounts are matched by Google's account ID, never by email address. New accounts land on `/install`.

Who can create an account:
- Addresses listed in `GOOGLE_ALLOWED_EMAILS` (comma-separated) become **members**.
- With `GOOGLE_SIGNUP=open`, anyone else becomes a **guest**. Guests and members never see each other's shared posts, media or avatars. Guests can't use the legacy todo endpoints and are limited to 100 MB per file (profile photos included), 500 MB of storage and 1000 changes a day; at most 10 sign up per day and `GOOGLE_MAX_GUESTS` (50) in total.

Manage guests with `docker exec think_tank_api python manage_guests.py list|block <name>|unblock <name>`.

Public pages (no sign-in): `/about` explains the app and its features, `/install` shows how to add it to a home screen.

## Prerequisites

**For Docker deployment (recommended):**
- Docker Engine 24+ and Docker Compose v2

**For direct install (no Docker):**
- Python 3.13+
- Node.js 20+ and npm

## Environment

`./setup.sh` creates `.env` from `.env.example` and generates both secrets. To do it by hand:

```
# Required
COOKIE_SECRET=<random string>          # generate with: openssl rand -hex 32
INTERNAL_API_KEY=<random string>       # generate with: openssl rand -hex 32

# Optional: daily email digest + healthcheck alerts (send_daily_email.py, healthcheck.py)
MAIL_SERVER=smtp.gmail.com
MAIL_PORT=587
MAIL_USE_TLS=True
MAIL_USERNAME=you@example.com
MAIL_PASSWORD=<gmail app password>
MAIL_DEFAULT_SENDER=you@example.com
```

Notifications use `NTFY_URL` (default `https://ntfy.sh`) and `APP_URL` (the address a notification opens). To change them, add them under the `flask` service's `environment` in `docker-compose.yml`.

## Deploy with Docker (recommended)

The volume paths in `docker-compose.yml` (and the `cd` in `deploy.sh`) are absolute; change them to match where you cloned the repo.

```bash
git clone <repo-url> think_tank
cd think_tank
./setup.sh
```

`setup.sh` creates `.env` with generated secrets, initialises `notes.db` and `uploads/`, builds and starts the containers, then walks you through creating your first user.

**Rebuilding after code changes:**

```bash
./deploy.sh   # rebuilds both images and force-recreates
```

Services:
- Frontend: `http://localhost:3004`
- API (Docker network): `http://flask:6000`

**Common operations:**

```bash
# View logs
docker logs think_tank_frontend --tail=50 -f
docker logs think_tank_api --tail=50 -f

# Rebuild after frontend changes
docker compose build --no-cache nextjs && docker compose up -d --force-recreate nextjs

# Rebuild after backend changes
docker compose build --no-cache flask && docker compose up -d --force-recreate flask

# Stop everything
docker compose down
```

## Run directly (no Docker)

For local development without containers.

**Backend (Flask):**

```bash
cd think_tank
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

# First run creates notes.db automatically via init_db()
touch notes.db
mkdir -p uploads

# Start the API (use the same INTERNAL_API_KEY for the frontend)
export INTERNAL_API_KEY=<same as .env>
gunicorn -b 127.0.0.1:6000 -w 1 --threads 4 --preload app:app
# or for hot reload during dev:
# FLASK_APP=app.py flask run --port 6000
```

**Frontend (Next.js):**

```bash
cd frontend
npm install

# Point the frontend at your local Flask
export API_URL=http://localhost:6000
export COOKIE_SECRET=<same as .env>
export INTERNAL_API_KEY=<same as .env>
export PORT=3004

npm run dev        # dev mode with hot reload
# or for production:
# npm run build && npm start
```

Open `http://localhost:3004`.

## Creating users

`create_users.py` is an interactive script — it prompts you for usernames and passwords one at a time. No hardcoded names. Passwords are never echoed to the terminal or saved to disk. Existing users are detected and skipped, so it's safe to re-run at any time to add more users.

```bash
# Docker
docker exec -it think_tank_api python create_users.py

# Direct install
python3 create_users.py
```

Each new user gets the default 7 categories seeded automatically.

## Notifications and time capsules (cron)

`notify.py` opens due capsules and sends the ntfy pushes. It runs inside the API container from a host cron entry:

```bash
*/10 * * * * docker exec think_tank_api python notify.py >> /path/to/think_tank/notify.log 2>&1
```

## Daily email digest (cron)

`send_daily_email.py` queries all ideas captured on the current Vancouver-local date and emails them as an HTML list. It runs **on the host**, not inside Docker, so it reads `notes.db` directly from the bind-mount path.

```bash
# 1. Fix the DB path at the top of send_daily_email.py if your repo is not at
#    /home/ardi/think_tank (the script hardcodes DB_PATH).

# 2. Install its deps into a venv (shared with the Flask venv is fine)
pip install python-dotenv pytz

# 3. Test it once
python3 send_daily_email.py

# 4. Add to crontab — 8am Vancouver time daily
crontab -e
# 0 8 * * * cd /path/to/think_tank && /path/to/.venv/bin/python send_daily_email.py >> /var/log/think_tank_email.log 2>&1
```

Requires the `MAIL_*` env vars from the Environment section. For Gmail, use an [app password](https://myaccount.google.com/apppasswords), not your account password.

## Healthcheck alerts

`healthcheck.py` inspects the `think_tank_api` and `think_tank_frontend` containers and emails an alert if either is not running.

```bash
# Test once
python3 healthcheck.py

# Run every 5 min via cron
# */5 * * * * cd /path/to/think_tank && /path/to/.venv/bin/python healthcheck.py >> /var/log/think_tank_health.log 2>&1
```

Uses the same `MAIL_*` env vars as the daily digest.

## Expose publicly with Tailscale Funnel

Tailscale Funnel puts your local service on the public internet over HTTPS (valid cert, no port forwarding, no DNS setup). You need Tailscale installed and logged in on the host.

**One-time setup:** there's a helper script — `./setup-funnel.sh` — which runs:

```bash
sudo tailscale funnel --https=10000 --set-path / --bg http://127.0.0.1:3004
```

Flag-by-flag:
- `--https=10000` — Tailscale's public listener. Funnel only allows 443, 8443, and 10000; this config uses 10000 because 443 is taken by other services on the host.
- `--set-path /` — mount the proxy at the URL root (everything under `/` goes to the backend).
- `--bg` — run as a persistent service (survives reboots, detaches from your shell).
- `http://127.0.0.1:3004` — the local upstream to proxy to (Next.js frontend).

Your app is now live at `https://<machine-name>.<tailnet>.ts.net:10000` (e.g. `https://ardi.tail351339.ts.net:10000`). Tailscale issues a Let's Encrypt cert automatically.

**Other useful commands:**

```bash
tailscale funnel status          # show what's currently exposed
sudo tailscale funnel --https=10000 off   # stop exposing
tailscale funnel reset           # tear down all funnel config on this node
tailscale serve status           # serve = tailnet-only; funnel = public
```

**Notes:**
- Funnel must be enabled in the admin console under **Access Controls → Funnel** before the CLI will work.
- The Next.js cookie-auth middleware still runs, so the public URL is gated by the login page — don't disable it.

## Database schema

SQLite at `notes.db` (bind-mounted, never commit). WAL mode enabled.

| Table | Purpose |
|-------|---------|
| `users` | username, hashed password, avatar_filename |
| `ideas` | content, timestamp, media type, owner, location, `parent_id` (replies), `prompt`, `client_id` (offline retries) |
| `idea_media` | filename, media_type, file_size, linked to idea |
| `categories` | user-defined categories with color + sort order |
| `idea_categories` | many-to-many ideas ↔ categories |
| `shared_feed` | idea_id, shared_by, shared_at (UNIQUE on idea_id) |
| `feed_stars` | user_id, idea_id (UNIQUE per pair) |
| `moods` | mood_value (1–10), timestamp, user_id, label, cause, idea_id (optional link) |
| `tags`, `idea_tags` | user-defined tags and their links to ideas |
| `ideas_fts` | FTS5 search index |
| `capsules` | sealed time capsules and unlock dates |
| `notify_settings` | per-user ntfy topic and nudge preferences |
| `todo`, `completed_todo` | legacy internal to-do list |

## API conventions

Browser and capture-client requests go through the Next.js proxy at `/api/flask/*`. Private uploads and thumbnails require current access on every request.

## Key files

```
app.py                              Flask API (all endpoints)
Dockerfile.api                      Flask Docker image
docker-compose.yml                  Service definitions
notify.py                           Capsule opening + ntfy pushes (cron)
send_daily_email.py                 8am daily email digest (cron)
healthcheck.py                      Service health checker

frontend/
  app/
    layout.tsx                      Root layout — BiometricGate, SWR config, service worker
    page.tsx                        Main app shell (tabs: Ideas, Search, Feed, Stats, Rewind)
    login/page.tsx                  Login page
    ideas/[id]/page.tsx             Idea detail / edit / share
    feed/[ideaId]/page.tsx          Feed post detail
    api/auth/route.ts               Password login, sets cookie
    api/auth/device, restore        Device token issue and session restore
    api/flask/[...path]/route.ts    Proxy to Flask :6000
    api/yt-preview/route.ts         YouTube oEmbed proxy (cached 1h)
  components/
    auth/                           BiometricGate, PasswordGate, BiometricToggle
    ideas/                          IdeaCard, IdeaFeed, CaptureSheet, Flashback
    feed/                           FeedView, FeedPostCard, AvatarCircle, ShareConfirmSheet
    mood/                           MoodSlider, MoodSheet, MoodButton
    location/                       LocationPill, LocationToggle
    stats/                          StatsView, charts
    reflect/                        Rewind, Wrapped, Thread
    tags/                           TagChips, TagManager
    ui/                             GlowCard, VoiceMemoPlayer, YouTubePreview, LinkPreview
  lib/
    api.ts                          All fetch calls to /api/flask/*
    hooks/use-ideas.ts              SWR hook — ideas with optimistic mutations
    hooks/use-feed.ts               SWR hook — feed + starred posts
    outbox-store.ts                 Offline capture queue
    machines/                       Pure recorder + outbox state machines
    reflection-prompts.json         Bundled reflection prompts
    biometric.ts                    WebAuthn helpers
  proxy.ts                          Next.js middleware — cookie auth check
  public/sw.js                      Service worker — cache-first for static assets
```

## Tests

```bash
.venv/bin/python -m pytest        # API tests (pip install pytest)
cd frontend && npm run verify     # exhaustive model check of the recorder and outbox state machines
```

## Data persistence

- `notes.db` — SQLite, bind-mounted from `./notes.db` in the project root. Init happens automatically on first Flask start (`init_db()` in `app.py`).
- `uploads/` — media files, bind-mounted from `./uploads`. Per-user subdirs: `uploads/<username>/`, `uploads/avatars/`.
- Both are gitignored. Never delete, never commit.
- Back up `notes.db` regularly — the whole app's state lives in that one file. A simple `cp notes.db notes.db.bak-$(date +%Y%m%d)` in cron is enough.

## Performance experiments

See the [personal reliability handoff](docs/superpowers/plans/2026-12-05-personal-reliability-handoff.md) for the implementation order and the [synthetic lab](bench/personal-lab/README.md) for repeatable benchmarks.
