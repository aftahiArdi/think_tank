// Unsent "reply to past you" text, kept per note so closing Rewind, the app
// being killed, or a reload never loses it. PENDING_KEY marks the note whose
// reply box was open, so the next launch reopens Rewind on that note.

const DRAFTS_KEY = "tt-reply-drafts";
const PENDING_KEY = "tt-reply-pending";

function readAll(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(DRAFTS_KEY) || "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

export function getReplyDraft(id: number): string {
  return readAll()[String(id)] ?? "";
}

export function setReplyDraft(id: number, text: string) {
  try {
    const all = readAll();
    if (text.trim()) {
      all[String(id)] = text;
      localStorage.setItem(PENDING_KEY, String(id));
    } else {
      delete all[String(id)];
      if (localStorage.getItem(PENDING_KEY) === String(id)) localStorage.removeItem(PENDING_KEY);
    }
    localStorage.setItem(DRAFTS_KEY, JSON.stringify(all));
  } catch {
    /* storage unavailable */
  }
}

/** The note to reopen Rewind on, if a reply to it was being written. */
export function pendingReplyId(): number | null {
  try {
    const id = Number(localStorage.getItem(PENDING_KEY));
    return id && getReplyDraft(id) ? id : null;
  } catch {
    return null;
  }
}

/** Rewind was closed on purpose: keep the text, but don't reopen on launch. */
export function clearPendingReply() {
  try {
    localStorage.removeItem(PENDING_KEY);
  } catch {
    /* storage unavailable */
  }
}
