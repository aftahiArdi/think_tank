# iPhone polish, planned alongside private-notes encryption

Found in a headless-browser audit (iPhone-sized screen, 4x CPU slowdown, 1,900 sample notes). Not yet confirmed in Safari on a real iPhone. To be planned together with the private-notes (end-to-end encryption) work.

## Status (2026-12-02)
Items 1-5 are built and pass headless-browser checks. Still open: confirming all of it in Safari on a real iPhone.

## Gaps, by priority
- [x] **1. Small tap targets** (Apple recommends 44px): a 28px button on home, "See the whole shelf" (16px tall), "Open note" (25px), the search text box (23px), tag colour and delete buttons in Settings. *Symptom: missed or repeated taps.*
- [x] **2. React #418 on reload** (seen twice): first drawn screen doesn't match what the app then expects. Cause not traced. *Symptom: possible flicker or extra redraw.*
- [x] **3. Long scrolling:** 8 brief stalls over 30 screens in "All", worst about 0.1 s. *Symptom: slight hitches, mainly on older phones.*
- [x] **4. Videos are not compressed before upload.** *Symptom: slow uploads and playback on mobile data.*
- [x] **5. No custom launch screen.** *Symptom: a plain screen while the installed app opens.*

## Planning alongside encryption
- Do 1 and 2 first: small, contained, and they don't depend on encryption.
- 3: re-measure once notes are decrypted on the device, since that adds work while scrolling.
- 4: design together with encrypted media, so video is compressed first, then encrypted.
- 5: independent.
- The weekly word-count leaderboard counts words on the server; encrypted notes will need the device to report its own count.

## Done when
- Tap targets are at least 44px, no #418 on reload, and speed stays within 10% of the current build.
- Checked on a real iPhone.
