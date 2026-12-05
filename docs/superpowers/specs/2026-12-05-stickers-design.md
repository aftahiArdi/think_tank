# Stickers on notes

Status: **approved in chat 2026-12-04**. Not to be deployed until the user says so.

## Intent
A friend asked to drop random stickers onto notes, as you can onto chat bubbles
(`/home/ardi/sticker.png`). A quiet, playful extra: invisible unless used.

## Approaches
| | What | Trade-off |
|---|---|---|
| **Chosen: bring your own** (sticker keyboard box, paste, upload) | Personal stickers | Tray starts empty |
| Built-in pack | Instant | Not the random personal ones in the screenshot |

A web page cannot open the Apple sticker drawer. The keyboard box is unproven on
a real iPhone; remove it if it does not work.

## Design
- One small sticker button in an open note's header. It opens a tray and lets
  stickers move; "Done" closes it. Outside that mode stickers ignore touches, so
  reading, scrolling and links work as before.
- Tap a tray sticker to add it. Drag to move, pinch (or drag the corner handle)
  to resize and rotate, drag to the bin to remove.
- Positions are fractions of the note's width, measured from the top of its
  text, so they hold across screens and on the shared copy.
- Saved per note; visible (read only) when the note is shared to the feed.
- Pictures are trimmed, shrunk to 512 px WebP and stripped of metadata.
- Limits: 200 stickers in a tray, 40 on a note, 15 MB per picture; guests keep
  their storage cap.

## Non-goals
Animated stickers (first frame only), stickers on feed cards, a built-in pack.
