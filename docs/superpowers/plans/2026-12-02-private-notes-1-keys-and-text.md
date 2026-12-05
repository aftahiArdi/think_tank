# Private Notes, Plan 1: Spikes, Keys and Encrypted Text — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A preview account can set a passphrase, write text notes that the server stores only as ciphertext, and read them on any unlocked device.

**Architecture:** The browser holds a random AES-256-GCM account key; the server stores it only wrapped (by passphrase and by recovery code) and stores each private note as one opaque `cipher` string. Everything is behind a preview allowlist, so no other account changes behaviour.

**Tech Stack:** Next.js 16.5 / React 19 / TypeScript, WebCrypto, `hash-wasm` (Argon2id), Flask + SQLite, pytest, `node:test` (Node 20).

**Spec:** `docs/superpowers/specs/2026-12-02-private-notes-e2e-design.md`

## Where this sits
| Plan | Spec stages | Contents |
|---|---|---|
| **1 (this)** | 0, 1 | Spikes, keys, unlock screens, encrypted text |
| 2 | 2 | Local sync, search, stats, Wrapped, Rewind, flashbacks, moods, tags, capsules, place names |
| 3 | 3 | Photos, voice, sketches, video, thumbnails |
| 4 | 4 | Outside capture, sharing |
| 5 | 5 | Conversion, cleanup, parity and speed checks, release, sign-up offer |

Plans 2–5 are written after the one before them works. Plan 3 depends on Task 1's video result.

## Global Constraints
- Only usernames in env `PRIVATE_NOTES_PREVIEW` (comma-separated, default empty) can turn this on. Use throwaway test accounts only: until plans 2–4, search, stats, media and sharing do not work on encrypted notes.
- Accounts without private notes behave exactly as today. Encryption code is loaded with dynamic `import()` only when needed.
- AES-256-GCM, fresh random 96-bit IV per encryption, additional data binds username, note `client_id` and field.
- Argon2id: `memKiB: 65536, iterations: 3, parallelism: 1`, 16-byte random salt. Passphrase at least 10 characters.
- Recovery code: 160 random bits, Crockford base32, shown as 8 groups of 4.
- The passphrase, recovery code and unwrapped key never leave the device and are never logged.
- No idea is ever deleted by this work. Never delete or commit `notes.db` or `uploads/`. Back up `notes.db` before first deploying a schema change.
- Speed: first load, tab switching, scrolling and saving within 10% of baseline (about 1.5 s first load, 2.1 s for eight tab switches, 2,000 notes, CPU 4x).
- UI never says "end-to-end encrypted" or that all notes are protected.
- `frontend/AGENTS.md`: read the relevant guide in `node_modules/next/dist/docs/` before writing Next.js code.
- Frontend files imported by `verify/` use relative imports, not `@/`.
- Commit locally per task. Do not push or deploy without the owner saying so.

## Review Focus
1. A note queued offline on a locked or newly signed-in device: stays queued, is never sent as plain text, is never dropped (Task 6).
2. Setup abandoned before the recovery code is confirmed: account stays off, nothing stored, no note encrypted (Task 7).
3. Two devices setting up at once: the second is refused and the first keys are never overwritten (Task 3).
4. One damaged or swapped ciphertext: that note shows "Can't unlock this note", the rest of the feed renders, and saving never overwrites it with blank text (Task 5).
5. An old cached app version sending plain text for a private account: refused, and the text is kept on the device (Tasks 4 and 6).

## File Structure
| File | Responsibility |
|---|---|
| `frontend/lib/crypto/vault.ts` | Pure crypto: keys, wrapping, recovery code, note sealing |
| `frontend/lib/crypto/key-store.ts` | Unwrapped key in IndexedDB, per username |
| `frontend/lib/crypto/session.ts` | This device's state: off / locked / unlocked |
| `frontend/lib/crypto/notes.ts` | Turning API ideas into readable ideas and back |
| `frontend/lib/machines/private-setup.ts` | Pure setup-flow reducer |
| `frontend/components/private/private-notes.tsx` | Settings section: set up, unlock, change passphrase, forget device |
| `frontend/components/private/unlock-banner.tsx` | Home prompt when locked |
| `app.py` | `account_keys` table, `/keys` routes, `cipher` on ideas |
| `test_private_notes.py`, `frontend/verify/test-vault.ts` | Tests |

---

### Task 0: Clean starting point
- [ ] **Step 1:** With the owner's go-ahead, commit the current uncommitted work on `main`, excluding secrets (`git status` must show no `.env`, `notes.db*`, `uploads/`). Include the spec and this plan.
- [ ] **Step 2:** `git checkout -b private-notes-1`
- [ ] **Step 3:** `.venv/bin/python -m pytest -q && (cd frontend && npm run verify)` — expected: 138 passed, all `OK`.

### Task 1: Spikes (throwaway, answers two risks)
**Files:** Create `frontend/verify/bench-private.ts`, `frontend/public/spike/video.html`, `frontend/public/spike/sw.js`; Create `docs/superpowers/specs/2026-12-02-private-notes-spike-results.md`

- [ ] **Step 1:** `bench-private.ts`: generate 2,000 notes of about 140 characters; time (a) AES-GCM decrypting all, (b) building a word-prefix index, (c) 100 prefix queries matching `_fts_query` semantics (AND of words, last word prefix). Print milliseconds. Run it in headless Chromium with CPU throttle 4x (Playwright is in the scratch venv; bundle with `tsc`). Pass: decrypt + index < 1000 ms, p95 query < 150 ms.
- [ ] **Step 2:** `spike/video.html` + `spike/sw.js` (scope `/spike/`): pick a video, encrypt it in 1 MiB AES-GCM chunks into Cache Storage, play it from `/spike/media` with the service worker decrypting and answering `Range` requests (206). Show time-to-first-frame and whether seeking works. Nothing is uploaded.
- [ ] **Step 3:** Ask the owner before deploying the spike. They test on the iPhone, installed to the home screen, with a 50 MB and a 200 MB video.
- [ ] **Step 4:** Record both results. Pass for video: plays, seeks, starts under 3 s for 50 MB. If it fails, ask the owner whether download-then-play is acceptable before plan 3.
- [ ] **Step 5:** Delete `frontend/public/spike/`; commit the benchmark and results.

### Task 2: Crypto core
**Files:** Create `frontend/lib/crypto/vault.ts`, `frontend/verify/test-vault.ts`; Modify `frontend/package.json`

**Interfaces — Produces:**
```ts
export interface KdfParams { alg: "argon2id"; salt: string; memKiB: number; iterations: number; parallelism: number }
export interface VaultRecord { version: 1; kdf: KdfParams; wrappedPassphrase: string; wrappedRecovery: string; publicKey: string; wrappedPrivateKey: string }
export interface NotePayload { content: string; prompt?: string; location?: { latitude: number; longitude: number; name?: string | null } }
export class WrongSecretError extends Error {}
export class CipherError extends Error {}
export function createVault(passphrase: string, username: string): Promise<{ record: VaultRecord; recoveryCode: string; key: CryptoKey }>
export function unlockWithPassphrase(record: VaultRecord, passphrase: string, username: string): Promise<CryptoKey>
export function unlockWithRecovery(record: VaultRecord, code: string, username: string): Promise<CryptoKey>
export function changePassphrase(record: VaultRecord, secret: { passphrase: string } | { recoveryCode: string }, next: string, username: string): Promise<VaultRecord>
export function sealNote(key: CryptoKey, username: string, clientId: string, payload: NotePayload): Promise<string>
export function openNote(key: CryptoKey, username: string, clientId: string, cipher: string): Promise<NotePayload>
```
Returned `key`s are non-extractable. Note format: `tt1.<iv b64url>.<ciphertext b64url>`; additional data `tt1|<username>|<clientId>|note`. Recovery code wrapping uses HKDF-SHA256. The key pair is ECDH P-256, private half wrapped by the account key (used by plan 4).

- [ ] **Step 1: Write the failing tests** in `verify/test-vault.ts` (`node:test`, `node:assert`):
  - `round trip`: `openNote(…sealNote(k,"sam","c1",{content:"héllo 👋",prompt:"p"}))` deep-equals the payload.
  - `fresh iv`: sealing the same payload twice gives different strings; neither contains `héllo`.
  - `passphrase and recovery unlock the same key`: a note sealed with the created key opens with both.
  - `recovery code format`: matches `/^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/`; lower case, spaces, and `o`/`i`/`l` typed for `0`/`1`/`1` still unlock.
  - `wrong secret`: wrong passphrase, wrong code and wrong username reject with `WrongSecretError`.
  - `bound to its note`: opening with clientId `c2`, another username, or one flipped ciphertext character rejects with `CipherError`.
  - `change passphrase`: new one unlocks, old one rejects, earlier notes still open, `wrappedRecovery` unchanged.
  - `short passphrase`: `createVault("123456789","sam")` rejects.
  - `record leaks nothing`: `JSON.stringify(record)` contains neither passphrase nor recovery code.
- [ ] **Step 2:** Add `"test:crypto": "tsc --target es2022 --module commonjs --moduleResolution node --strict --skipLibCheck --types node --outDir /tmp/tt-test verify/test-vault.ts && NODE_PATH=$PWD/node_modules node --test /tmp/tt-test/verify/test-vault.js"`. Run it; expected: fails, module not found.
- [ ] **Step 3:** `npm install hash-wasm`; implement `vault.ts`.
- [ ] **Step 4:** `npm run test:crypto && npx tsc --noEmit` — expected: all pass.
- [ ] **Step 5:** Commit.

### Task 3: Server key storage
**Files:** Modify `app.py` (`init_db`, new routes), `docker-compose.yml` (flask env `PRIVATE_NOTES_PREVIEW`), `.env.example`; Create `test_private_notes.py`

**Interfaces — Produces:**
- `_ensure_private_schema(cursor)`: table `account_keys(user_id INTEGER PRIMARY KEY, record TEXT NOT NULL, created_at TEXT, updated_at TEXT)`; columns `ideas.cipher TEXT`, `capsules` untouched. Called from `init_db`.
- `_private_on(cursor, user_id) -> bool`
- `GET /keys` → `{"enabled": bool, "offered": bool, "record": VaultRecord | null}`
- `POST /keys` `{record}` → 201; 403 not offered; 409 already exists; 400 malformed (missing field, wrong `version`, `kdf.memKiB < 65536`, any string over 4096 chars)
- `PUT /keys` `{record}` → 200; 404 if none; `publicKey`, `wrappedPrivateKey` and `wrappedRecovery` must equal the stored ones (400)

Neither route joins `_OPEN_ENDPOINTS`.

- [ ] **Step 1: Write failing tests** (reuse the `client` fixture from `test_reflection.py`, then call `_ensure_private_schema`): `test_not_offered_by_default` (403, `offered` false); `test_create_and_read_back`; `test_second_setup_refused_and_first_kept` (409, stored record unchanged); `test_keys_are_per_user`; `test_requires_internal_key` (401 without it); `test_rejects_weak_kdf` (400); `test_put_cannot_replace_recovery_or_keypair` (400).
- [ ] **Step 2:** `.venv/bin/python -m pytest test_private_notes.py -q` — expected: FAIL.
- [ ] **Step 3:** Implement. `POST` uses a plain `INSERT`, so the primary key settles a race (catch `IntegrityError` → 409).
- [ ] **Step 4:** Full `pytest -q` — expected: all pass.
- [ ] **Step 5:** Commit.

### Task 4: Server stores encrypted text
**Files:** Modify `app.py` (`create_idea`, `update_idea`, `_serialize_idea`, every idea query that selects `parent_id` and `prompt` — find them all with grep, `share_idea`); add `cipher TEXT` to the `ideas` schema in `test_reflection.py`, `test_search.py`, `test_tags.py`, `test_ideas_date_range.py`; Test `test_private_notes.py`

**Interfaces — Produces:**
- `POST /ideas` and `PATCH /ideas/<id>` accept `cipher` (string, `tt1.` prefix, ≤ 200,000 chars). Create requires `client_id`. Stored with `content=''`, `prompt=NULL`.
- Ideas serialise with `cipher` and `client_id` (both `null` for plain notes).
- For a private account on a request carrying the internal key: create with non-empty `content`, `prompt` or `latitude` and no `cipher` → 409 `{"error": "private_notes_required"}`.
- Patching plain `content` onto a note that has `cipher` → 409, same error. Sharing a note with `cipher` → 409 `{"error": "private_note_not_shareable"}`.
- Direct capture without the internal key is unchanged until plan 4.

- [ ] **Step 1: Write failing tests:** `test_cipher_note_stores_no_plaintext` (row has `content=''`, `prompt` NULL, search for the word returns 0); `test_cipher_without_client_id_rejected` (400); `test_cipher_from_account_without_keys_rejected` (400); `test_plaintext_from_private_account_refused` (409, no row); `test_direct_capture_still_works`; `test_retry_same_client_id_stored_once`; `test_patch_plaintext_over_cipher_refused` (cipher unchanged); `test_share_cipher_note_refused`; `test_list_and_detail_return_cipher`; `test_plain_account_unchanged`.
- [ ] **Step 2:** Run — expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Full `pytest -q` — expected: all pass.
- [ ] **Step 5:** Commit.

### Task 5: Device key and reading notes
**Files:** Create `frontend/lib/crypto/key-store.ts`, `session.ts`, `notes.ts`; Modify `frontend/lib/api.ts` (`fetchIdeas`, `fetchIdea`, `updateIdea`, `createIdea`), `frontend/lib/types.ts`, `frontend/components/ideas/idea-card.tsx`, `frontend/app/ideas/[id]/page.tsx`; Test `frontend/verify/test-vault.ts`

**Interfaces — Consumes:** Task 2 functions; Task 3/4 shapes.
**Produces:**
```ts
// types.ts: Idea gains  cipher?: string | null; client_id?: string | null; unreadable?: boolean
// key-store.ts
saveKey(username: string, key: CryptoKey): Promise<void>; loadKey(username: string): Promise<CryptoKey | null>; forgetKey(username: string): Promise<void>
// session.ts
type PrivateState = "off" | "locked" | "unlocked"
getPrivateState(): Promise<PrivateState>   // flag cached in localStorage `tt-private:<user>`, so it works offline
markPrivate(on: boolean): void; currentKey(): Promise<CryptoKey | null>; forgetDevice(): Promise<void>   // also removes `tt-feed-cache:<user>`
subscribePrivate(listener: () => void): () => void
// notes.ts
readIdeas(ideas: Idea[], key: CryptoKey | null, username: string): Promise<Idea[]>
```
`readIdeas` returns plain notes untouched (no crypto import for lists with no `cipher`). A note that can't be opened gets `content: ""`, `unreadable: true`.

- [ ] **Step 1: Failing tests:** `plain ideas pass through by identity`; `cipher ideas get content, prompt and location`; `one bad cipher marks only that note unreadable`; `locked device marks all cipher notes unreadable`.
- [ ] **Step 2:** Run `npm run test:crypto` — expected: FAIL.
- [ ] **Step 3:** Implement. `createIdea` and `updateIdea` seal when the state is `unlocked` and throw `Error("Unlock private notes first")` when `locked`. Cards and detail page show "Can't unlock this note" for `unreadable`, with editing and saving disabled.
- [ ] **Step 4:** `npm run test:crypto && npx tsc --noEmit && npm run lint` — expected: no new errors.
- [ ] **Step 5:** Commit.

### Task 6: Offline outbox encrypts on send
**Files:** Modify `frontend/lib/machines/outbox.ts` only if a new event is needed (not expected), `frontend/lib/outbox-store.ts` (`send`); Create `frontend/lib/crypto/capture-body.ts`; Test `frontend/verify/test-vault.ts`

**Interfaces — Produces:**
`captureBody(clientId: string, payload: CapturePayload, state: PrivateState, key: CryptoKey | null, username: string): Promise<Record<string, unknown> | "locked">`
Plain accounts get exactly today's body. Private bodies carry `cipher`, `client_id`, `captured_at`, `category_id`, `tag_ids`, `parent_id` — never `content`, `prompt`, `latitude`, `longitude`.

- [ ] **Step 1: Failing tests:** `plain body unchanged` (deep-equals today's shape); `private body has no readable fields` (JSON contains none of the content, prompt or coordinates); `locked returns "locked"`.
- [ ] **Step 2:** Run — expected: FAIL.
- [ ] **Step 3:** Implement. In `send`: `"locked"` → `{ kind: "retry", unreachable: false }`. A 409 `private_notes_required` → `markPrivate(true)` and retry. Call `flushOutbox()` from a `subscribePrivate` listener so unlocking sends the queue.
- [ ] **Step 4:** `npm run test:crypto && npm run verify` — expected: all pass, outbox invariants unchanged.
- [ ] **Step 5:** Commit.

### Task 7: Setup, unlock and settings screens
**Files:** Create `frontend/lib/machines/private-setup.ts`, `frontend/components/private/private-notes.tsx`, `unlock-banner.tsx`; Modify `frontend/components/home-client.tsx` (inline Settings dialog near `<GoogleLink />`; banner above the feed), `frontend/verify/check-machines.ts`. Not `components/settings/settings-dialog.tsx`: it is unused.

**Interfaces — Produces:**
```ts
type SetupPhase = "intro" | "passphrase" | "working" | "recovery" | "confirm" | "saving" | "done" | "error"
setupNext(state: SetupState, event: SetupEvent): SetupState
```
Invariants for the checker: `saving` is reachable only through `confirm` with the last recovery group matching; closing from any phase before `done` stores nothing; no phase is a dead end.

Screen rules: Settings section renders only if `GET /keys` says `offered` or `enabled`. Setup text states plainly: "If you lose your passphrase, your recovery code and every signed-in device, these notes cannot be recovered." and "Preview: search, stats, photos, voice and sharing don't work on private notes yet." On success: `saveKey`, `markPrivate(true)`. Locked: unlock by passphrase or recovery code. Unlocked: change passphrase, "Forget this device".

- [ ] **Step 1:** Add the setup machine's invariants to `check-machines.ts`; run `npm run verify` — expected: FAIL.
- [ ] **Step 2:** Implement the reducer; run — expected: `OK`.
- [ ] **Step 3:** Build the two components; `npx tsc --noEmit && npm run lint && docker compose build nextjs` — expected: success.
- [ ] **Step 4:** Commit.

### Task 8: End-to-end check, speed and handover
**Files:** Create `frontend/verify/e2e-private.py` (Playwright, throwaway containers on their own network and a temporary database, never the live one); Modify `README.md`

- [ ] **Step 1:** Script: set up preview user → write a note → SQLite row has no readable word → reload shows it → second browser context sees locked → unlock shows it → offline capture then unlock sends it → close setup early leaves account off → a plain user's flow is unchanged and loads no `hash-wasm` chunk.
- [ ] **Step 2:** Run — expected: every step `PASS`, no console errors.
- [ ] **Step 3:** Speed: same sample data, CPU 4x, five runs, old image vs new, for a plain account and a private account. Expected: within 10% on first load, eight tab switches, scrolling, saving. Report the table.
- [ ] **Step 4:** README: preview flag and its limits. Commit.
- [ ] **Step 5:** Report to the owner. Deploy only on their word: back up `notes.db`, `docker compose up -d --build`, leave `PRIVATE_NOTES_PREVIEW` empty unless they name a test account.
