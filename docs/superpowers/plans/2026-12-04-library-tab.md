# Library Tab Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Library tab listing your own attachments and links by type, opening on Audio.

**Architecture:** A new Flask blueprint `library.py` (like `music.py`) serves pages of 50. A lazily loaded React view reuses the existing player, song rows and thumbnails. Stats moves to the header.

**Tech Stack:** Flask, SQLite, Next.js 16, React 19, SWR, pytest, node:test.

**Spec:** `docs/superpowers/specs/2026-12-04-library-tab-design.md`

## Global Constraints

- Header, left to right: Stats, Mood, Settings (plus Write on desktop). Bottom bar: Ideas, Search, Feed, Library, Rewind.
- Chips in order: Audio (opens first), YouTube, Spotify, Links, Video, Images, Files. Own notes only. Pages of 50.
- Download links only where the account is allowed, within the existing daily limit.
- The view is a dynamic import, so app start gets no slower.
- Another session (`ardi-5f`) is editing theme files and the Search tab: before editing `app.py`, `home-client.tsx` or `frontend/lib/media.ts`, check it is finished or agree the sections. Stage only files a task names.

## Review Focus

- `%` or `_` typed in the search box: matched literally.
- A note with several links, or the same link twice: each distinct link listed once.
- Links followed by punctuation or wrapped in brackets: the trailing `.` `,` `)` is not part of the link.
- Many files with the same timestamp across a page boundary: none skipped or repeated.
- Switching chips quickly: an older response never replaces the newer chip's list.

---

### Task 1: `GET /library`

**Files:** Create `library.py`, `test_library.py`. Consumes `links.py`. Modify `app.py` (register the blueprint beside the music one).

**Interfaces:** Produces `GET /library?type=<audio|youtube|spotify|links|video|image|file>&q=&before=` → `{"items": [...], "next": str | null}`.
- Media item: `{kind:"media", id, idea_id, filename, original_name, media_type, file_size, timestamp, snippet, url}`; `url` is `/api/flask/uploads/<filename>`; `type=image` includes `sketch`.
- Link item: `{kind:"link", idea_id, url, timestamp, snippet, content}`.
- `next` is an opaque `"<timestamp>|<id>"` cursor. Link types page by note (50 notes). `q` matches file name or note text, case-insensitively. `youtube` hosts: `youtube.com`, `www.`, `m.`, `music.youtube.com`, `youtu.be`; `spotify`: `open.spotify.com`; `links`: every http(s) link.
- Link rules come from `links.py` (owned by `ardi-5f`, shared with the Search links filter): `link_sql(alias='i')`, `has_link(text)`, `extract_links(text) -> list[str]` (distinct, in order, trailing punctuation trimmed), `link_kind(url) -> 'youtube' | 'spotify' | 'link' | None`. Do not write a second implementation; It exists, with test_links.py; treat it as read-only. Only lowercase http(s) URLs count.

- [ ] **Step 1:** Write failing tests (client fixture as in `test_search.py`): `test_extract_links_trims_punctuation` (`"see (https://youtu.be/abc). https://youtu.be/abc, ok"` → `["https://youtu.be/abc"]`); `test_audio_is_own_only_newest_first`; `test_image_includes_sketch`; `test_youtube_ignores_lookalike_host` (`https://notyoutube.com/x` appears under `links` only); `test_q_treats_percent_literally`; `test_pages_do_not_skip_equal_timestamps` (120 files, one timestamp: 3 pages, 120 distinct ids); `test_unknown_type_is_400`; `test_signed_out_is_401`.
- [ ] **Step 2:** `.venv/bin/pytest test_library.py -q`. Expected: FAIL, 404 or no module `library`.
- [ ] **Step 3:** Implement the blueprint; escape `q` for `LIKE ... ESCAPE`; order by `(timestamp, id)` descending.
- [ ] **Step 4:** `.venv/bin/pytest -q`. Expected: all pass.
- [ ] **Step 5:** Commit.

### Task 2: Client helpers

**Files:** Create `frontend/lib/library.ts`, `frontend/verify/test-library.ts`. Modify `frontend/package.json` (`test:library`, same form as `test:media`).

**Interfaces:** Produces `LIBRARY_TYPES` (ordered `{key, label}` list, `audio` first), types `LibraryItem` and `LibraryPage` matching Task 1, `libraryUrl(type, q, before?) : string`, `toTrack(item): Track` using `trackInfo` and `coverUrl` from `lib/media.ts`.

- [ ] **Step 1:** Failing tests: order of labels; `libraryUrl` encodes `q="a&b %"`; `toTrack` of `aardi/5_Queen_-_Bohemian.yt-abc.m4a` gives artist `Queen`, title `Bohemian`, `ideaId 5`; an uploaded `aardi/6_my_mix.m4a` gives `artwork null`.
- [ ] **Step 2:** `npm run test:library`. Expected: FAIL, module missing.
- [ ] **Step 3:** Implement. **Step 4:** run again; expected PASS. **Step 5:** Commit.

### Task 3: The tab and the header

**Files:** Create `frontend/components/library/library-view.tsx`. Modify `components/layout/bottom-nav.tsx` (`TabName` replaces `stats` with `library`, icon `Library`, label `Library`; keep `stats` as a view reachable from the header), `components/layout/header.tsx` (stats button before `MoodButton`), `components/home-client.tsx` (pass `onStatsClick`, key `4` opens Library, dynamic import).

**Interfaces:** Consumes Task 2. Produces `LibraryView()`.

- [ ] **Step 1:** Build the view: chips, search box (250 ms debounce), "Load more". SWR key is `libraryUrl(...)`, so a stale response cannot replace another chip's list. Audio rows use `SongRow` with the loaded audio items as queue; images and video a 3-column grid with `/uploads/thumb/240/` for images; files `FileCard`; links an Open anchor (`target="_blank" rel="noopener noreferrer"`), plus `NoteSongs` for YouTube and Spotify. Every row links to `/ideas/<id>`. Empty and error states say what happened.
- [ ] **Step 2:** `cd frontend && npx tsc --noEmit && npx eslint components/library components/layout components/home-client.tsx && npm run test:library && npm run test:media`. Expected: no errors.
- [ ] **Step 3:** Run the built app against a database copy and check at 390 px width: Audio opens first, a song plays and the next one queues, Stats opens from the header, nav fits.
- [ ] **Step 4:** Commit.
- [ ] **Step 5:** Ask the user before rebuilding and restarting; coordinate with `ardi-5f`.
