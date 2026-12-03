import { NextRequest, NextResponse } from "next/server";
import { AUTH_COOKIE, USER_COOKIE, cookieOptions, issueToken, verifyToken } from "@/lib/auth-token";
import { FLOW_COOKIE, Flow, exchangeCode, flaskAuth, publicUrl } from "@/lib/google-auth";

function go(path: string) {
  const response = NextResponse.redirect(`${publicUrl()}${path}`);
  response.cookies.set(FLOW_COOKIE, "", { maxAge: 0, path: "/api/auth/google" });
  return response;
}

function readFlow(request: NextRequest): Flow | null {
  try {
    return JSON.parse(request.cookies.get(FLOW_COOKIE)?.value || "null");
  } catch {
    return null;
  }
}

export async function GET(request: NextRequest) {
  const flow = readFlow(request);
  const code = request.nextUrl.searchParams.get("code");
  const state = request.nextUrl.searchParams.get("state");
  const fail = (reason: string) =>
    go(flow?.mode === "link" ? `/?google=${reason}` : `/login?error=${reason}`);
  if (!flow || !code || state !== flow.state) return fail("google_failed");

  try {
    const identity = await exchangeCode(code, flow);
    if (!identity) return fail("google_failed");

    if (flow.mode === "link") {
      // Link to whoever is signed in on this device, and only them.
      const cookie = request.cookies.get(AUTH_COOKIE);
      const session = cookie ? await verifyToken(cookie.value) : null;
      if (!session) return go("/login");
      const res = await flaskAuth("POST", "link", { user: session.username, body: identity });
      if (res.status === 409) return fail("google_taken");
      return res.status === 200 ? go("/?google=linked") : fail("google_failed");
    }

    const res = await flaskAuth("POST", "login", { body: identity });
    if (res.status === 403) return fail("google_unknown");
    if (res.status === 429) return fail("google_full");
    if (res.status !== 200) return fail("google_failed");
    const username = res.data.username as string;
    // New accounts go to the install instructions first.
    const response = go(res.data.created ? "/install" : "/");
    const isHttps = publicUrl().startsWith("https:");
    response.cookies.set(AUTH_COOKIE, await issueToken(username), cookieOptions(isHttps, true));
    response.cookies.set(USER_COOKIE, username, cookieOptions(isHttps, false));
    return response;
  } catch {
    return fail("google_failed");
  }
}
