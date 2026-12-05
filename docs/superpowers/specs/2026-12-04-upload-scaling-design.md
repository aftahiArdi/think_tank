# Resumable uploads, job queue and backend scaling

Status: **approved 2026-12-04**, with the 500 MB maximum. Nothing here is built yet.

## Intent
Think Tank should stay fast with 10+ people, including when several of them send
large photos, videos and files at once. A dropped connection must not mean
starting over. Built from maintained open source parts, with credit.

## Goals
- Uploads resume after a lost connection, a closed app or a server restart.
- Slow work (HEIC conversion, thumbnails, music downloads) runs outside web requests.
- The feed stays responsive while uploads and jobs run.
- No file is lost or attached twice.

## Non-goals
- Uploading while the app is closed on iPhone (no Background Sync or Fetch there).
- Cloud object storage as the primary copy.
- Redis, Postgres or more than one server.
- Rewriting Flask or Next.js.

## Anti-goals
- Re-encoding or shrinking media more than the app already does.
- Filling the disk, or letting guests get around their limits.
- Breaking the iOS Shortcut, which keeps using `POST /upload`.

## Approaches
| | What | Trade-off |
|---|---|---|
| A | Tune the current path | Least work, no resume |
| **B (chosen)** | tusd + tus-js-client + a job queue | Resume and isolation; two more containers |
| C | Direct to Cloudflare R2 | Scales further; storage cost, media leaves home |

## Open source parts
| Part | Use | Licence |
|---|---|---|
| [tusd](https://github.com/tus/tusd) v2, version pinned | Upload server | MIT |
| [tus-js-client](https://github.com/tus/tus-js-client) | Resumable client | MIT |
| [huey](https://github.com/coleifer/huey) with `SqliteHuey` | Job queue, retries, priorities, periodic tasks | MIT |
| [idb](https://github.com/jakearchibald/idb) | IndexedDB outbox | check before adding |
| [Serwist](https://github.com/serwist/serwist) | Service worker caching with expiry limits | check before adding |

Credit: `THIRD_PARTY_NOTICES.md` with each licence text, plus a header comment
with the source URL on any adapted code. Use libraries as dependencies rather
than copying them. Do not copy code from AGPL projects such as Immich.

## Design

```
phone ── Funnel /files ──> tusd ──hooks──> Next (checks cookie) ──> Flask
  │                          │ writes uploads/.incoming/
  └── Funnel / ──> Next ──> Flask (gunicorn 4×4) ──> SQLite
                                   │ enqueue
                              huey consumers: fast lane | slow lane
```

### Upload path
- Funnel mounts `/files` straight to tusd (bound to 127.0.0.1), so file bytes skip
  Next and Flask. **Spike first:** confirm path handling and cookies through Funnel.
- tusd flags: `-behind-proxy`, `-base-path /files/`, `-upload-dir`, `-max-size`,
  `-disable-download`, `-hooks-http`, `-hooks-http-forward-headers Cookie`.
- `pre-create` goes to a Next route that verifies the login cookie, then asks
  Flask to check ownership of the note, file type, size, guest limits and free
  disk. Flask records an `upload_sessions` row and assigns a random ID. Refusal
  uses `RejectUpload`. The hook route also requires a secret only tusd holds.
- Later requests on an upload are authorised by its unguessable URL.
- `post-finish` moves the file atomically (same filesystem) into
  `uploads/<user>/`, inserts `idea_media` and queues processing. A unique upload
  ID makes this safe to run twice.
- Registration keeps the rules of `POST /upload`: allowed types including
  documents (`media_type 'file'`, served download-only), filename cleaning and
  audio types. Both paths share that code.
- tusd does not reliably retry `post-finish`, so a job every minute registers any
  finished upload that was missed.
- The same job deletes incomplete uploads older than 48 hours and releases their
  reserved space. I found no built-in expiry in the tusd docs.
- The client shows "processing" until Flask reports the media as attached.

### Client
- Text capture already has an offline outbox (`lib/outbox-store.ts`, state logic
  in `lib/machines/outbox.ts`, checked by `npm run verify`). The media queue
  follows the same pattern, with its states in a pure machine that is
  model-checked, and attaches files to notes that outbox has already synced.
- The hook route must be let through `proxy.ts`, so that a missing cookie gives a
  clean `RejectUpload` instead of a 401 that tusd turns into a 500.
- tus-js-client with `retryDelays` and `findPreviousUploads`. No `chunkSize`
  unless the spike shows the proxy needs it.
- Files wait in an IndexedDB outbox until the server confirms, and resume when
  the app is reopened. If the browser refuses the space, upload without the outbox
  and say so. Sign-out clears the outbox.
- 3 files at a time per device.
- If `/files` is unreachable (for example opening port 3004 directly), fall back
  to `POST /upload`.

### Jobs
- A separate queue database, so queue writes do not contend with notes.
- Fast lane (thumbnails, HEIC): 2 workers. Slow lane (music): 4 workers to start,
  tuned by measurement.
- One person may hold at most 2 slow-lane slots while others wait. huey has no
  per-user fairness, so this is our own small check.
- The same song is downloaded once and then copied or hard-linked to each note.
- Failures retry with a delay, then show an error with a retry button.
- `music.py` moves onto this queue after `ardi-ac` finishes its feature.

### API workers
- gunicorn `-w 4 --threads 4`.
- First move per-process state to SQLite or make it safe across processes: login
  failures, guest write counts and reservations, guest and Google sign-up locks,
  user ID cache, thumbnail temporary files (unique names).
- Speed up `/stats/overview` (80 ms today).

### Service worker
- Cache only successful responses.
- Size and age limits on thumbnails and app files.
- Keep today's rules: no API JSON caching, network first for `/`.

### Limits
| | Value |
|---|---|
| Max file, members | 500 MB (unchanged for now) |
| Max file, guests | 100 MB, 500 MB total (unchanged) |
| Refuse new uploads when free disk is under | 40 GB |

### Backups
- Exclude `.incoming/` from the R2 sync.
- Remove the 300 MB skip so every finished upload is backed up. This uses more R2
  storage and more of the connection.

### Private notes
The approved end-to-end encryption design is not built. The upload path must treat
a file as opaque bytes and allow processing to be skipped, so it still fits.

## Targets
Measured on a copy, before and after:
- 10 simultaneous 500 MB uploads: API p95 under 200 ms, API and Next memory growth under 300 MB.
- Killing the connection or tusd mid-upload: it resumes, with a matching checksum.
- Mixed reads at 10 concurrent: p95 under 150 ms (454 ms today).

Funnel has non-configurable bandwidth limits with no published number, so upload
speed from outside the tailnet is measured, not promised.

## Rollout
Each stage ships alone and can be undone.
1. Measure today, and spike `/files` through Funnel.
2. Safe multiple workers.
3. Queue, with thumbnails and HEIC moved onto it.
4. tusd and the new client behind a setting, then on by default.
5. Music onto the queue, service worker changes.

Image builds re-download dependencies and count against the 50 GB daily limit.

## Left to the builder
Table layouts, route names, container wiring, test structure.
