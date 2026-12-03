# Private notes: end-to-end encryption (option B)

Status: **approved 2026-12-02** (opt-in). Nothing here is built yet.

## Intent
Personal notes are encrypted on the person's device, so the stored data cannot
be read by whoever holds the server's disk, database or backups. The app stays a
web app (PWA). Speed and features must hold up.

## Goals
- Personal notes, media, tags, moods and locations are stored only as ciphertext
  for accounts that turn this on.
- Every current feature keeps working (see "Parity checklist").
- No noticeable slowdown (see "Speed budget").
- No note is ever lost during conversion.

## Non-goals
- Encrypting notes shared to the feed (they stay readable by the server).
- Protection against someone who controls the server and changes the app's code.
  The server delivers the code, so no web app can promise this.
- An App Store app.

## Anti-goals
- Claiming "end-to-end encrypted" before an account's old data is converted and
  readable copies are removed.
- A switch that appears before search, stats and media work on encrypted notes.

## Approaches
| | What | Trade-off |
|---|---|---|
| A | Only notes marked private | Small, low risk; most notes stay readable |
| **B (chosen)** | All personal notes; sharing publishes a readable copy | Real privacy for personal notes; search and stats move to the device |
| C | Also encrypt the shared feed | Needs key exchange and membership changes |

Within B: **opt-in per account** (chosen). New accounts are offered it at
sign-up and can skip; anyone can turn it on later in Settings. Accounts that
leave it off behave exactly as today. The app shows each person whether their
own notes are protected, and never claims that all notes are.
Considered instead: on by default for new accounts, or required for everyone.

## Keys
- A random 256-bit account key encrypts everything (AES-256-GCM, WebCrypto,
  fresh 96-bit IV each time; record id, user id and field name as additional data).
- The server stores that key only wrapped: once by a passphrase (Argon2id), once
  by a random recovery code shown at setup and confirmed by retyping part of it.
- The passphrase is separate from the login password (the server sees that one)
  and works for Google sign-in accounts.
- Each device keeps the unwrapped key as a non-extractable CryptoKey in
  IndexedDB. Sign-out removes it, along with local readable caches.
- Changing the passphrase rewraps the key; notes are not re-encrypted.
- Lose passphrase, recovery code and all signed-in devices: notes are gone.
- An account key pair (public key on the server) lets outside capture be sealed.

## What is encrypted
Note text, prompt text, capsule text, photos, video, voice, sketches, thumbnails,
original file names, tag names, mood values/labels/causes, coordinates and place
names.

Still visible to the server: usernames, email, avatars, timestamps, media type
and size, counts, stars, which tag ids and replies link to which notes, capsule
open dates, and anything shared.

## Where the work moves
| Feature | Today | After |
|---|---|---|
| Feed, date ranges, starred, replies | Server | Same queries; device decrypts each page |
| Search, tag filter | Server full-text index | Index built on the device in a Web Worker, same word and prefix matching |
| Stats, books progress, Wrapped, Rewind, flashbacks, mood charts | Server | Computed on the device; port the Python logic and test both against the same fixtures |
| Thumbnails, HEIC conversion | Server | Device makes thumbnails before upload; HEIC decoded natively where possible, otherwise a decoder loaded only when needed |
| Photo, voice, sketch playback | Direct file URL | Service worker decrypts; decrypted thumbnails cached |
| Video | Streamed | Encrypted in chunks and served with range support by the service worker |
| Time capsules | Server withholds text | Server withholds ciphertext until the date |
| Notifications | No note text | Unchanged |
| Offline outbox | Plain request | Encrypts before sending; keeps `client_id` de-duplication |
| Place names | Server looks up and stores | Device asks, server looks up without storing, device encrypts |
| Sharing | Link to the note | Publishes a readable copy after a clear confirmation; editing or unsharing updates or deletes it |
| Shortcuts, MCP gateway and legacy capture endpoints | Plain text stored | Server seals it to the account's public key on arrival and discards the plain text; a device later re-encrypts it. The server sees it briefly |

Sync: the device keeps an encrypted copy of its notes in IndexedDB and fetches
only changes. Stats are computed on the server today to avoid sending every
note's text to the phone; the local copy is what keeps that saving.

## Converting existing data
1. Take a full backup and rehearse on a copy of the data.
2. A signed-in, unlocked device converts in small batches; resumable.
3. Each item is uploaded, read back, decrypted and compared before its readable
   original is removed.
4. Then remove: search index entries, old AI summaries, legacy embedding and
   to-do text belonging to the account, readable thumbnails and uploads; vacuum
   the database.
5. Remove or expire older readable copies: local database backups, off-site
   backups and their trash. Until then the account is shown as "converting".

No idea is ever deleted: only readable copies of content that has been verified
in encrypted form. Steps that delete data are listed and confirmed by the server
owner first.

## Speed budget
Measured against the current build on the same sample data (about 2,000 notes,
CPU slowed 4x). Baseline today: first load about 1.5 s, eight tab switches about
2.1 s.
- First load, tab switching, scrolling, saving a note: within 10% of baseline.
- Search results: under 150 ms after typing pauses.
- Stats and Wrapped: under 300 ms.
- Encryption code loads only for accounts that use it.

Unavoidable differences, accepted by approving this:
- A new device asks for the passphrase and does a one-time sync (about a second
  to unlock, longer for the first download).
- Uploading media takes slightly longer on the phone; large videos may start
  playing later.
- Conversion runs once and needs the app open.

If a budget or checklist item fails, the switch is not released.

## Parity checklist
Capture (text, photo, video, voice, sketch, offline), prompts, feed, flashback,
date range, filters, stars, tags, search, note detail and edit, delete, replies,
Rewind, stats, books progress, Wrapped, mood log and charts, capsules,
notifications, sharing and feed stars, outside capture, location, link previews,
themes, Face ID lock, Google and password sign-in, install shortcuts.

## Build order (switch stays hidden until stage 5)
0. Spikes on a real iPhone: encrypted video through a service worker; search over
   2,000 notes. If video fails, fall back to download-then-play and ask first.
1. Keys, unlock and recovery screens, encrypted text capture and sync.
2. Search, stats, Wrapped, Rewind, flashbacks, moods, tags on the device.
3. Media and thumbnails.
4. Outside capture and sharing.
5. Conversion, cleanup, speed and parity checks, then release to one account,
   then to the sign-up offer and Settings for everyone.

## Planned alongside
iPhone polish, in `docs/issues/iphone-polish.md`. Tap targets and the React #418
reload error can go first; scroll tuning is re-measured with decryption in
place; video compression is designed with encrypted media.

The weekly word-count leaderboard (added after approval) counts words on the
server. For protected accounts the device must report its own weekly count,
which tells the server that number. Add to the parity checklist.

## Left to the builder
Database layout, sync format, chunk size, libraries for Argon2id and HEIC, screen
wording.
