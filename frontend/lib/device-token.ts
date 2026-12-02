// Client side of the "remember this device" token (see lib/auth-token.ts).
const KEY = "tt-device";
const AT_KEY = "tt-device-at";
const DAY = 24 * 60 * 60 * 1000;

export function saveDeviceToken(token: string | undefined | null) {
  if (!token) return;
  try {
    localStorage.setItem(KEY, token);
    localStorage.setItem(AT_KEY, String(Date.now()));
  } catch {
    /* storage unavailable */
  }
}

export function getDeviceToken(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function clearDeviceToken() {
  try {
    localStorage.removeItem(KEY);
    localStorage.removeItem(AT_KEY);
  } catch {
    /* storage unavailable */
  }
}

/** Fetch a fresh token at most once a day while signed in (also gives
 *  people who logged in before this existed a token without re-entering). */
export async function refreshDeviceTokenDaily() {
  try {
    const at = Number(localStorage.getItem(AT_KEY) || 0);
    if (getDeviceToken() && Date.now() - at < DAY) return;
    const res = await fetch("/api/auth/device");
    if (res.ok) saveDeviceToken((await res.json()).device);
  } catch {
    /* offline: try again next launch */
  }
}

/** Try to sign back in with the stored token. Returns the username or null. */
export async function restoreSession(): Promise<string | null> {
  const token = getDeviceToken();
  if (!token) return null;
  try {
    const res = await fetch("/api/auth/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device: token }),
    });
    if (res.status === 401) {
      clearDeviceToken();
      return null;
    }
    if (!res.ok) return null;
    const data = await res.json();
    saveDeviceToken(data.device);
    return data.username as string;
  } catch {
    return null;
  }
}
