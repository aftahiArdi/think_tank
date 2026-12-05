// Server side of "Sign in with Google": OAuth 2.0 authorization code flow with
// PKCE, state and nonce. The ID token comes straight from Google's token
// endpoint over TLS, so its claims are checked without re-verifying the
// signature (OpenID Connect Core 3.1.3.7).
import http from "node:http";
import crypto from "node:crypto";

export const FLOW_COOKIE = "think_tank_oauth";
const API_URL = process.env.API_URL || "http://localhost:6000";

export interface Flow {
  state: string;
  nonce: string;
  verifier: string;
  mode: "login" | "link";
}

export interface Identity {
  sub: string;
  email: string;
  email_verified: boolean;
}

export const publicUrl = () => (process.env.PUBLIC_URL || "http://localhost:3004").replace(/\/$/, "");
export const redirectUri = () => `${publicUrl()}/api/auth/google/callback`;
export const googleConfigured = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

const random = () => crypto.randomBytes(32).toString("base64url");

export function startFlow(mode: Flow["mode"]): { flow: Flow; url: string } {
  const flow: Flow = { state: random(), nonce: random(), verifier: random(), mode };
  const query = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID || "",
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: "openid email",
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: crypto.createHash("sha256").update(flow.verifier).digest("base64url"),
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return { flow, url: `https://accounts.google.com/o/oauth2/v2/auth?${query}` };
}

export async function exchangeCode(code: string, flow: Flow): Promise<Identity | null> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: process.env.GOOGLE_CLIENT_ID || "",
      client_secret: process.env.GOOGLE_CLIENT_SECRET || "",
      redirect_uri: redirectUri(),
      grant_type: "authorization_code",
      code_verifier: flow.verifier,
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) return null;
  const { id_token } = await res.json();
  if (typeof id_token !== "string") return null;
  const claims = JSON.parse(Buffer.from(id_token.split(".")[1] || "", "base64url").toString() || "{}");
  const issuerOk = claims.iss === "https://accounts.google.com" || claims.iss === "accounts.google.com";
  if (!issuerOk || claims.aud !== process.env.GOOGLE_CLIENT_ID) return null;
  if (!(claims.exp > Date.now() / 1000) || claims.nonce !== flow.nonce) return null;
  if (!claims.sub || !claims.email) return null;
  return { sub: claims.sub, email: claims.email, email_verified: claims.email_verified === true };
}

/** Call Flask's /auth/google/* routes. Only server code sends X-Auth-Server. */
export function flaskAuth(
  method: "GET" | "POST" | "DELETE",
  path: "login" | "link" | "status",
  { user, body }: { user?: string; body?: unknown } = {},
): Promise<{ status: number; data: Record<string, unknown> }> {
  const payload = body ? JSON.stringify(body) : "";
  return new Promise((resolve, reject) => {
    const req = http.request(
      new URL(`${API_URL}/auth/google/${path}`),
      {
        method,
        headers: {
          "X-Internal-Key": process.env.INTERNAL_API_KEY || "",
          "X-Auth-Server": "1",
          ...(user ? { "X-Think-Tank-User": user } : {}),
          ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode || 500, data: JSON.parse(Buffer.concat(chunks).toString()) });
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.on("error", reject);
    req.end(payload || undefined);
  });
}
