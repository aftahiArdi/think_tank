# Tags — Design

**Date:** 2026-08-07
**Status:** Approved, ready for implementation planning

## Problem

There is no way to mark an idea as belonging to something. A `categories`
feature exists in the database and in three React components, but it is not
wired into any screen: `CategoryManager`, `CategoryFilter`, and `CategoryBadge`
are imported nowhere, and `capture-sheet.tsx` carries a `categoryId?: number`
parameter with no control attached to it. Four of 2477 ideas have a category.

Categories were not abandoned — they were never finished. That is the failure
mode this design exists to avoid.

## Goal

Tag an idea at capture time with one tap, tag an older idea when you revisit it,
and filter search to a single tag with one tap.

Tags sit **on top of** categories rather than replacing them. Categories remain
one broad bucket per idea; tags are many labels marking what is important about
an idea.

## Constraints

- **No friction at capture time.** Tags are chosen from a saved list by tapping
  a chip. No typing, no autocomplete, no free-form entry during capture.
- **Nothing disappears.** Deleting a tag removes the tag and its assignments,
  never the ideas carrying it.
- Follow existing patterns: SWR with optimistic updates, all browser→Flask
  calls through the `/api/flask/*` proxy, Vancouver timezone.

## Context measured from the live database

- 2477 ideas, 4 with a category
- 8 categories, two of them both named `Misc` — no uniqueness constraint
- Search rework (FTS5 + Ollama semantic) is implemented: `GET /ideas/search`
  and `POST /search` are live

## Non-goals

- Auto-tagging via Ollama
- Tag filtering in the main feed — search only
- Bulk-tagging the existing 2477-idea backlog
- Tag-based analytics or stats
- Free-form tag creation from the capture sheet

---

## 1. Data model

Two new tables, created in the migration block at `app.py:136` alongside the
existing FTS5 setup.

```sql
CREATE TABLE IF NOT EXISTS tags (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#71717a',
    sort_order INTEGER NOT NULL DEFAULT 0,
    user_id INTEGER NOT NULL DEFAULT 1 REFERENCES users(id),
    UNIQUE(user_id, name)
);

CREATE TABLE IF NOT EXISTS idea_tags (
    idea_id INTEGER NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
    tag_id  INTEGER NOT NULL REFERENCES tags(id)  ON DELETE CASCADE,
    PRIMARY KEY (idea_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_idea_tags_tag ON idea_tags(tag_id);
```

`UNIQUE(user_id, name)` prevents the duplicate-`Misc` situation categories fell
into. The composite primary key on `idea_tags` makes a repeated assignment a
no-op rather than a duplicate row.

`ON DELETE CASCADE` on both foreign keys drops assignments cleanly when either
side is deleted, without orphan rows and without touching `ideas`.

**Rejected alternatives.** Reusing the `categories` table with a `kind`
discriminator welds two concepts the user has stated are separate and forces a
`WHERE kind` guard into every existing category query. A denormalized
`tags TEXT` column on `ideas` turns filtering into a `LIKE '%important%'` scan
where `important` matches `not-important`, and makes renaming a tag a string
rewrite across every row.

**No backfill.** Existing ideas have no tags. They gain them as they are
revisited.

---

## 2. Backend (`app.py`)

### 2.1 Shared idea serializer

The row→idea dict assembly is copy-pasted across `/ideas`, `/ideas/search`,
`/ideas/by-date`, `/ideas/starred`, `/ideas/random`, `/ideas/on-this-day`, and
more — the same ~20-line block in eight places. Adding a `tags` array to the
`Idea` shape means editing all eight identically.

Extract `_serialize_idea(row, media, tags)` returning the canonical shape, and
route those endpoints through it. Contained to endpoints this feature already
touches, and it is the difference between adding tags in one place versus eight.

A companion `_tags_for_ideas(cursor, idea_ids) -> dict[int, list[dict]]` fetches
tags for a page of ideas in a single query, keeping the N+1 out of every
endpoint.

### 2.2 Tag CRUD

| Endpoint | Behavior |
|---|---|
| `GET /tags` | List for the user, ordered by `sort_order`, each with `idea_count` via `LEFT JOIN idea_tags … GROUP BY` |
| `POST /tags` | `{name, color?}` → 201. Empty name → 400. Duplicate name for the user → 409 |
| `PATCH /tags/<id>` | Rename, recolor, reorder. Rename collision → 409 |
| `DELETE /tags/<id>` | Deletes the tag; cascade removes assignments. Ideas untouched |

All scoped to `get_user_id()`, returning 401 when absent, matching the existing
category endpoints.

### 2.3 `PUT /ideas/<id>/tags`

Body `{"tag_ids": [1, 4]}`. Replaces the idea's entire tag set.

Replace-whole-set rather than add/remove endpoints because the UI is a toggle
row that always knows the complete desired state. One idempotent call avoids the
half-applied state two racing toggles would produce.

Validates that every id in `tag_ids` belongs to the requesting user — a foreign
tag id returns 400 rather than silently attaching. Returns the idea's resulting
tag list.

### 2.4 Tag-aware reads

- `POST /ideas` accepts an optional `tag_ids` array, applied in the same
  transaction as the insert, so a capture stays one request.
- `GET /ideas` accepts `tag_id`, filtering via `JOIN idea_tags`. Existing
  pagination is unchanged, so tag browsing gets it for free.
- `GET /ideas/search` accepts `tag_id`, intersecting the FTS match with the
  tag. bm25 ordering is preserved. `total` reflects the filtered count.
- `POST /search` accepts `tag_id`. Because vectors are held in an in-memory
  numpy matrix with parallel id lists, this is an id-set mask applied before
  the top-`limit` cut — "related by meaning, within this tag" at no extra cost.
  Applied alongside the existing `exclude_ids`.

An unknown or foreign `tag_id` on any read returns an empty result set, not an
error — a stale filter in the client should render as "nothing here", not a
failure.

---

## 3. Frontend

### 3.1 `lib/hooks/use-tags.ts`

SWR over `GET /tags`, following `use-ideas.ts`: optimistic create, rename,
recolor, and delete, with rollback on error. Respects the global SWR config
(no background revalidation).

### 3.2 `components/tags/tag-chips.tsx`

One component, two modes, identical visuals:

- `mode="select"` — capture sheet and detail page. Multi-toggle,
  `value: number[]`, `onChange(ids)`.
- `mode="filter"` — search. Single-select, `value: number | null`; tapping the
  active chip clears it.

Selected chips fill with the tag's color; unselected are outlined. Styling
mirrors the existing `CategoryFilter` so the row reads as native to the app.
Horizontally scrollable with `scrollbar-hide`, as the category filter does.

**Empty list.** When the user has no tags, the row renders a single
`＋ Add tags` chip linking to the tag manager in settings. Tags are not
pre-seeded: seeding is exactly what was done for categories, and none of them
were ever used. You define a tag when you first want one.

### 3.3 `components/tags/tag-manager.tsx`

Settings CRUD — create, rename, recolor from a fixed swatch set, reorder, and
delete. Delete confirms, and the confirmation states that ideas are kept.

### 3.4 `lib/hooks/use-search.ts`

Gains `tagId` state alongside `query`. Behavior:

| Query | Tag | Request | Section header |
|---|---|---|---|
| empty | none | none | current empty state |
| empty | set | `GET /ideas?tag_id=` — paginated, newest first | `TAGGED · n` |
| text | none | `GET /ideas/search` + `POST /search` | `MATCHES` / `RELATED` |
| text | set | both, with `tag_id` | `MATCHES` / `RELATED` |

Tapping a tag re-runs immediately with **no debounce** — a tap is deliberate,
unlike a keystroke. The 150ms text and 400ms semantic debounces still apply to
typing.

The existing monotonic-sequence guards gain the active tag as part of what each
response is validated against, so switching tags mid-flight cannot paint stale
results.

Returns `{ query, setQuery, tagId, setTagId, matches, related, isSearching,
isLoadingRelated, clear }`. `clear()` clears both query and tag.

### 3.5 Other components

- `components/search/search-bar.tsx` — **unchanged.** The chip row is a sibling
  beneath it in `home-client.tsx`, keeping the two independently testable.
- `components/home-client.tsx` — renders `TagChips` in filter mode under
  `SearchBar`; passes `tagId` through to `SearchResults`.
- `components/search/search-results.tsx` — renders the `TAGGED · n` section for
  the browse case; suppresses the `RELATED` section there, since there is no
  query to be related to.
- `components/ideas/idea-card.tsx` — small colored tag pills beneath the
  content, rendered only when the idea has tags, so the untagged majority sees
  no layout change.
- `components/ideas/capture-sheet.tsx` — `TagChips` in select mode; selected ids
  ride along in the `POST /ideas` body.
- `app/ideas/[id]/page.tsx` — `TagChips` in select mode, saving via
  `PUT /ideas/<id>/tags` on toggle with an optimistic update.
- `lib/types.ts` — `Tag` interface; `tags: Tag[]` added to `Idea`.
- `lib/api.ts` — `listTags`, `createTag`, `updateTag`, `deleteTag`,
  `setIdeaTags`; `tag_id` parameters added to `fetchIdeas`, `searchIdeasText`,
  and `searchIdeas`.

---

## 4. Error handling

| Failure | Behavior |
|---|---|
| Duplicate tag name for a user | 409; the manager shows "That tag already exists" and keeps the input |
| `tag_ids` contains a tag owned by another user | 400; nothing is written |
| Active filter tag is deleted elsewhere | Filter clears, search re-runs unfiltered |
| Unknown `tag_id` on a read | Empty result set with 200, not an error |
| Tag write fails | Optimistic update rolls back; sonner toast |
| Idea has no tags | `tags: []` — never null, so no per-call guards downstream |

---

## 5. Testing (`test_tags.py`)

Alongside `test_search.py` and `test_ideas_date_range.py`:

- `PUT /ideas/<id>/tags` adds, removes, and is idempotent when repeated
- `PUT /ideas/<id>/tags` with `[]` clears all tags
- Duplicate tag name for one user → 409; the same name under a different user
  succeeds
- Deleting a tag cascades to `idea_tags` and leaves the ideas intact
- `POST /ideas` with `tag_ids` creates the idea already tagged
- `GET /ideas?tag_id=` filters, paginates, and scopes to the requesting user
- `GET /ideas/search?tag_id=` returns the intersection of FTS matches and the
  tag, preserving bm25 order, with `total` reflecting the filter
- `POST /search` honors `tag_id` alongside `exclude_ids`
- `GET /tags` reports accurate `idea_count`
- `_serialize_idea` returns an identical shape for tagged and untagged ideas,
  with `tags: []` rather than null
- A `tag_ids` entry belonging to another user → 400, nothing written

---

## 6. Known trade-offs

**Tags and categories overlap conceptually.** Both label an idea, and a user
could reasonably reach for either. This is accepted: categories are one broad
bucket, tags mark what is important. If categories remain unused after tags
ship, removing them is a contained follow-up — nothing in this design depends
on them.

**No bulk tagging.** Tagging 2477 existing ideas one at a time is not
practical, so in effect tags describe new and revisited ideas only. A
multi-select mode in the feed is the obvious follow-up if the backlog turns out
to matter.

**Tag filtering is search-only.** The main feed keeps its existing Today/All
and media filters with no tag row, per the stated scope. If tag browsing gets
heavy use, promoting the chip row into the feed is straightforward — the
`GET /ideas?tag_id=` endpoint it needs already exists after this work.
