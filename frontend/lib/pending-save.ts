// "Save to my Think Tank" on a shared link. Signed-out visitors are sent to
// sign in; the link is remembered here and saved as soon as they're in.
const KEY = "tt-pending-save";
const MAX_AGE = 60 * 60 * 1000;

export type SaveResult = { id: number; already: boolean };

export async function savePublicNote(token: string): Promise<SaveResult | "signin" | "error"> {
  try {
    const res = await fetch(`/api/flask/public-links/${token}/save`, { method: "POST" });
    if (res.status === 401) return "signin";
    if (!res.ok) return "error";
    return (await res.json()) as SaveResult;
  } catch {
    return "error";
  }
}

export function rememberPendingSave(token: string) {
  try { localStorage.setItem(KEY, JSON.stringify({ token, at: Date.now() })); } catch { /* private mode */ }
}

export function takePendingSave(): string | null {
  try {
    const raw = localStorage.getItem(KEY);
    localStorage.removeItem(KEY);
    const v = raw ? (JSON.parse(raw) as { token?: unknown; at?: unknown }) : null;
    if (!v || typeof v.token !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(v.token)) return null;
    if (typeof v.at !== "number" || Date.now() - v.at > MAX_AGE) return null;
    return v.token;
  } catch {
    return null;
  }
}
