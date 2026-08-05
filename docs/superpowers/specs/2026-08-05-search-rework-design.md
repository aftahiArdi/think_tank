# Search Rework — Design

**Date:** 2026-08-05
**Status:** Approved, ready for implementation planning

## Problem

Search does not work. Not "works poorly" — two of its three moving parts are
non-functional.

1. **Semantic search is a stub.** `app.py:1435` is
   `return jsonify({'results': []}), 200`. Every press of Enter or tap of the
   `Deep` button makes a round trip and returns an empty array. The empty state
   at `search-results.tsx:97` then advises the user to press Enter for deep
   search — recommending the thing that just failed.

2. **Instant search sees 2% of the data.** `use-search.ts:14` builds its Fuse
   index over the `ideas` array from `useIdeas()`, which is page 1 (50 ideas)
   plus whatever pages have been scrolled. The database holds 2461 ideas. A
   search for a word written last March finds nothing and reports "No results
   found" with full confidence.

3. **Only `content` is searchable**, though that is acceptable for now — see
   Non-goals.

The `ideas.embedding` column exists and 549 rows are populated, but nothing in
the current code writes embeddings. Those vectors are residue from an abandoned
run, of unknown model and dimensionality.

## Goal

One text field that searches every idea, instantly, and also surfaces ideas that
match by meaning rather than wording. No modes, no buttons, no filters.

## Constraints

- **No user data leaves the machine.** Embeddings run on the local Ollama
  container, not a hosted API. This constraint drove the choice of embedding
  model and is not negotiable.
- Implementation stays straightforward — no vector database, no new service.
  Ollama and SQLite are both already running.

## Context measured from the live database and host

- 2461 ideas; voice transcripts are written into `ideas.content` by
  `/transcribe`, so they are covered for free
- 549 stale embeddings, unknown provenance — to be discarded
- SQLite build has **FTS5 available** (verified)
- `think_tank_ollama` container up, holds `llama3.2:3b`; reachable from Flask at
  `OLLAMA_URL` (`docker-compose.yml:15`)
- Host: 8 cores, 15 GB RAM
- `_ollama_chat` (`app.py:1648`) is the existing pattern for talking to Ollama

## Non-goals

- Filters of any kind — no chips, no date range, no category or media
  narrowing. Text field only.
- Searching daily recaps, moods, or the shared feed. Ideas only.
- Typo correction. See Known trade-offs.
- Replacing OpenAI Whisper in `/transcribe`. That endpoint still uploads audio
  off-machine. It is a real and separate concern, tracked outside this spec.

---

## 1. Backend (`app.py`)

### 1.1 Full-text index

Create an FTS5 virtual table shadowing `ideas.content`, in the same migration
block that currently handles column additions (~`app.py:136`):

```sql
CREATE VIRTUAL TABLE IF NOT EXISTS ideas_fts USING fts5(
    content,
    content='ideas',
    content_rowid='id',
    prefix='2 3'
);
```

`content='ideas'` makes it an external-content table — the text is not
duplicated, FTS5 stores only the index. `prefix='2 3'` builds prefix indexes so
as-you-type queries match on 2- and 3-character prefixes without a full scan.

Three triggers keep it in sync, so no application code has to remember to
update the index:

```sql
CREATE TRIGGER ideas_fts_ins AFTER INSERT ON ideas BEGIN
    INSERT INTO ideas_fts(rowid, content) VALUES (new.id, new.content);
END;
CREATE TRIGGER ideas_fts_del AFTER DELETE ON ideas BEGIN
    INSERT INTO ideas_fts(ideas_fts, rowid, content) VALUES('delete', old.id, old.content);
END;
CREATE TRIGGER ideas_fts_upd AFTER UPDATE ON ideas BEGIN
    INSERT INTO ideas_fts(ideas_fts, rowid, content) VALUES('delete', old.id, old.content);
    INSERT INTO ideas_fts(rowid, content) VALUES (new.id, new.content);
END;
```

One-time backfill at migration, guarded so it runs only when the table is empty:

```sql
INSERT INTO ideas_fts(rowid, content) SELECT id, content FROM ideas;
```

### 1.2 `GET /ideas/search`

Query params: `q` (required, non-empty after strip), `limit` (default 50, cap 100).

Query construction: split `q` on whitespace, strip FTS5 operator characters from
each token, append `*` to the final token for prefix matching, join with `AND`.
An empty result after sanitization returns `{'ideas': []}` rather than erroring.

Ranked by `bm25(ideas_fts)` ascending (FTS5 returns more-negative for better
matches), scoped to `user_id`, joined back to `ideas` and the same category and
media joins the feed endpoint uses. Returns full `Idea` objects in the feed's
response shape so `IdeaCard` renders them unmodified.

Response: `{'ideas': [...], 'total': <count>}`. Expected latency 5–10ms.

### 1.3 `_ollama_embed(texts: list[str]) -> list[list[float]]`

Sibling to `_ollama_chat`, POSTing to `{OLLAMA_URL}/api/embed` with model
`nomic-embed-text` (768 dimensions), configurable via `OLLAMA_EMBED_MODEL`.
Accepts a batch to keep the backfill efficient. Raises on connection failure;
callers decide how to degrade.

Requires a one-time pull into the existing volume:

```bash
docker exec think_tank_ollama ollama pull nomic-embed-text
```

### 1.4 Embedding storage

Reuse the existing `embedding` column, but store a `float32` **BLOB** rather
than JSON text: 3 KB per idea, ~7.4 MB total. JSON would be ~86 MB.

The 549 existing embeddings are discarded — model and dimensionality are
unknown, and mixing dimensionalities silently corrupts cosine results. The
migration nulls the column before backfill.

Vectors are held in a module-level numpy matrix plus parallel id and user_id
lists, loaded lazily on first search. After any embedding write the cache is
invalidated rather than appended to, so it cannot drift out of sync with the
database; the next search pays a ~50ms reload. Safe as module state because
gunicorn runs a single worker. `numpy` is added to `requirements.txt` — the only
new dependency.

### 1.5 New ideas embed on write

After an idea is created or its content updated, a daemon thread computes and
stores its embedding — the fire-and-forget pattern already used for daily
summaries, so a capture never blocks on Ollama. Failures are logged and left
alone; the idea is still fully findable via FTS, and `backfill_embeddings.py`
picks up stragglers.

### 1.6 `POST /search` — replaces the stub

Body: `{'query': str, 'limit': int = 10}`.

Embeds the query, cosine-compares against the in-memory matrix, returns the top
`limit` above a similarity floor of **0.35**, excluding ids the caller passes in
`exclude_ids` so the two result sections never show the same idea twice.
Response shape stays `{'results': [...]}` with full `Idea` objects plus a
`similarity` float.

If Ollama is unreachable or the model is missing, returns `{'results': []}` with
200 and logs the reason. Text search must never be affected by semantic failure.

Expected latency 50–100ms on CPU, dominated by the query embedding.

### 1.7 `backfill_embeddings.py`

Standalone script alongside `healthcheck.py`. Batches through all ideas lacking
an embedding, printing progress. Exits with a clear message — not a stack trace
— if Ollama is unreachable, since it runs under `profiles: [ollama]` and may be
down. Idempotent and resumable: re-running only processes rows still null.
Expected runtime a few minutes for 2461 ideas on CPU.

---

## 2. Frontend

### 2.1 `lib/hooks/use-search.ts` — rewritten

**Fuse.js is removed entirely**, along with its dependency. This is what
permanently fixes the 2%-of-data bug: the hook no longer receives an `ideas`
array and can no longer be limited by what the feed has loaded.

The hook takes no arguments and owns its fetching:

- `query` state, updated on every keystroke
- **150ms debounce** → `GET /ideas/search` → `matches`
- **400ms debounce** → `POST /search` (with `exclude_ids` from the current
  matches) → `related`

The two requests are independent, so the slower semantic call never delays the
text results. Stale responses are discarded by comparing against the current
query before setting state, preventing out-of-order results from overwriting
newer ones.

Returns `{ query, setQuery, matches, related, isSearching, isLoadingRelated, clear }`.

### 2.2 `components/search/search-results.tsx`

Two sections, both rendering `IdeaCard` so results are visually identical to the
feed and tap through to the detail page:

- `MATCHES · <n>` — text results, with matched terms highlighted
- `RELATED · by meaning` — semantic results, rendered only when non-empty

The related section shows its own small skeleton while loading, so the top of
the screen never shifts or flickers once matches have painted.

Empty state when a query returns nothing from both: plain "No ideas found" — the
current copy pointing at deep search is deleted along with the feature.

### 2.3 `components/search/search-bar.tsx`

Remove the `Deep` button and the `onDeepSearch` / `isSearchingDeep` props. Add a
clear (✕) button, shown when the field is non-empty.

### 2.4 `components/home-client.tsx`

`useSearch(ideas)` at line 86 becomes `useSearch()`. Update the `SearchBar` and
`SearchResults` prop lists to match their new signatures.

### 2.5 `lib/api.ts`

Add `searchIdeasText(q, limit)`. Update `searchIdeas` to accept `exclude_ids`.

---

## 3. Error handling summary

| Failure | Behavior |
|---|---|
| Ollama down / model missing | Related section renders nothing; text search unaffected |
| Embedding write fails on capture | Logged; idea still findable by text; backfill catches it later |
| FTS query is all operators/punctuation | Returns empty list, not a 500 |
| Semantic request resolves after query changed | Response discarded |

---

## 4. Testing (`test_search.py`)

Alongside the existing `test_ideas_date_range.py`:

- FTS triggers fire correctly on insert, update, and delete
- Prefix matching: `espres` finds `espresso`
- bm25 ordering puts a tight match above an incidental mention
- Multi-word queries AND correctly
- Punctuation-only and empty queries return `[]` with 200, not 500
- `GET /ideas/search` scopes results to the requesting user
- `POST /search` returns `{'results': []}` and logs when Ollama is unreachable
- `POST /search` honors `exclude_ids`
- Embedding round-trips through the float32 BLOB without precision loss

---

## 5. Known trade-offs

**No typo correction.** FTS5's `unicode61` tokenizer does not do fuzzy matching,
so `esspresso` will not match `espresso`. Prefix indexes cover truncation, and
the semantic layer catches a fair share of misspellings, since a typo'd query
still embeds near the right region. If this proves annoying in daily use, a
second FTS5 table with the `trigram` tokenizer is a contained follow-up.
Deliberately out of scope now.

**Related results depend on the backfill.** Until `backfill_embeddings.py`
completes, the related section is sparse. Text search is complete from the
moment the migration runs.
