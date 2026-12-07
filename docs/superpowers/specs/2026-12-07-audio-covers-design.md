# Album covers for any audio

**Why:** Ardi wants to put album art on his demos (and any audio: uploads, voice
memos, downloaded songs) and have it show when the note is shared by public link.
Approved in chat 2026-12-07 ("yes go ahead").

- **Set it:** each audio attachment has a cover button: pick a photo to set or change
  it, or remove it. Only the note's owner (idea page, Library). Downloaded songs: your
  picture replaces the automatic cover; removing it brings the automatic one back.
- **Shows:** the track's tile, the player bar and the phone's lock screen (songs and
  uploads go through the app player); voice memos show it beside the waveform.
- **Shared:** the public page shows it for every audio kind, and it is the link's
  preview image (og:image).

## Approaches
1. Same file as the automatic song cover, `uploads/.covers/<audio file>.jpg` (chosen):
   the share page, its "save a copy", the player and clean-up already use that path.
   The automatic cover is kept aside in `uploads/.covers-original/` while a custom one
   is set. A sidecar `.json` holds the custom cover's colours.
2. A new table + separate folder: cleaner split, but every reader of covers (share,
   copy, player, clean-up) would need a second lookup.
3. Embed the art into the audio file's tags: changes the user's file and doesn't help
   the web player or share page.

## Details (Claude's calls)
- Covers are squared to 600 px JPEG with colours worked out, like song covers.
- Media in API responses gains `cover` (URL with `?v=<mtime>` so a change shows at
  once despite caching) and `cover_palette` when a cover exists.
- Upload limit 15 MB, images only (whatever Pillow opens, HEIC included).
