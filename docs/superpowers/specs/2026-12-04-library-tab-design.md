# Library tab

Status: **approved 2026-12-04**.

## Intent
Get to your audio quickly, find YouTube, Spotify and other links as easily as in
Discord, and browse every attachment by type.

## Approaches
| | What | Trade-off |
|---|---|---|
| Chips inside Search | No new tab | Audio is two taps away |
| A sixth tab | One tap | Bar too tight on iPhone |
| **Chosen: Library takes Stats' slot; Stats moves to the header** | One tap, bar stays five | Stats becomes a smaller button |

## Design
- Header, left to right: Stats, Mood, Settings (plus Write on desktop). The
  header already has an unused stats button; it moves left of Mood.
- Bottom bar: Ideas, Search, Feed, Library, Rewind.
- Library chips: **Audio** (opens first) · YouTube · Spotify · Links · Video ·
  Images · Files. Your own notes only.
- A search box filters the chosen chip by file name, song, artist or note text.
- Audio: a list, newest first. Tapping plays it and queues the rest in the
  existing player. Each row opens its note and can be saved.
- Images and video: a grid using the existing thumbnails.
- Links: YouTube and Spotify rows offer Open, and Download where the account is
  allowed, within the current daily limit.
- Loaded in pages of 50 from a new `GET /library?type=&q=&before=` route.

## Non-goals
Playlists, editing tags on files, other people's media.

## Anti-goals
Making app start slower: the tab is loaded only when opened.
