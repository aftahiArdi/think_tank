// Signed login cookie shared by proxy.ts (verify) and /api/auth (issue).
//
// Format:  v2.<username>.<expiresAtUnixSeconds>.<hmac_hex("v2.<username>.<expiresAt>")>
//
// The expiry is inside the signed payload, so a copied cookie stops working
// after TOKEN_TTL_SECONDS instead of being valid forever.
//
// Legacy format "<username>.<hmac_hex(username)>" (no expiry) is still accepted
// until LEGACY_CUTOFF so nobody is logged out by the upgrade: proxy.ts swaps it
// for a v2 cookie on the next request. After the cutoff it is rejected.

export const AUTH_COOKIE = "think_tank_auth";
export const USER_COOKIE = "think_tank_user";
export const TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

const LEGACY_CUTOFF = Date.parse("2026-12-15T00:00:00Z");

// No fallback secret: with COOKIE_SECRET unset every token fails verification
// rather than being signed with a guessable default.
const SECRET = process.env.COOKIE_SECRET || "";

const encoder = new TextEncoder();

async function hmacKey(): Promise<CryptoKey | null> {
  if (!SECRET) return null;
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[0-9a-f]{64}$/.test(hex)) return null;
  const out = new Uint8Array(new ArrayBuffer(32));
  for (let i = 0; i < 32; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Constant-time signature check (crypto.subtle.verify), unlike a string compare. */
async function verifySig(payload: string, sigHex: string): Promise<boolean> {
  const key = await hmacKey();
  const sig = fromHex(sigHex);
  if (!key || !sig) return false;
  return crypto.subtle.verify("HMAC", key, sig, encoder.encode(payload));
}

export async function issueToken(username: string): Promise<string> {
  const key = await hmacKey();
  if (!key) throw new Error("COOKIE_SECRET is not set");
  const payload = `v2.${username}.${Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS}`;
  return `${payload}.${toHex(await crypto.subtle.sign("HMAC", key, encoder.encode(payload)))}`;
}

export interface VerifiedToken {
  username: string;
  /** True for a legacy cookie that should be replaced with a v2 one. */
  needsUpgrade: boolean;
}

export async function verifyToken(token: string): Promise<VerifiedToken | null> {
  const lastDot = token.lastIndexOf(".");
  if (lastDot < 1) return null;
  const payload = token.slice(0, lastDot);
  const sig = token.slice(lastDot + 1);

  if (payload.startsWith("v2.")) {
    const expDot = payload.lastIndexOf(".");
    const username = payload.slice(3, expDot);
    const expiresAt = Number(payload.slice(expDot + 1));
    if (!username || expDot <= 3 || !Number.isFinite(expiresAt)) return null;
    if (!(await verifySig(payload, sig))) return null;
    if (expiresAt * 1000 < Date.now()) return null;
    return { username, needsUpgrade: false };
  }

  // Legacy: payload is the bare username.
  if (Date.now() >= LEGACY_CUTOFF) return null;
  if (/^\d+$/.test(payload)) return null; // even older timestamp-only cookies
  if (!(await verifySig(payload, sig))) return null;
  return { username: payload, needsUpgrade: true };
}

/** Cookie options for both auth cookies. `secure` follows the request scheme so
 *  the Funnel (HTTPS) gets Secure cookies while plain-HTTP tailnet access still works. */
export function cookieOptions(isHttps: boolean, httpOnly: boolean) {
  return {
    httpOnly,
    sameSite: "lax" as const,
    secure: isHttps,
    maxAge: TOKEN_TTL_SECONDS,
    path: "/",
  };
}

export function requestIsHttps(headers: Headers, url: URL): boolean {
  const proto = headers.get("x-forwarded-proto");
  return proto ? proto.split(",")[0].trim() === "https" : url.protocol === "https:";
}
