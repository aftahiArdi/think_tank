import http from "node:http";
import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import {
  AUTH_COOKIE,
  USER_COOKIE,
  cookieOptions,
  issueDeviceToken,
  issueToken,
  requestIsHttps,
  verifyDeviceToken,
} from "@/lib/auth-token";

// node:http, not fetch: fetch refuses port 6000, where Flask listens.
function accountExists(username: string): Promise<boolean | null> {
  const url = new URL(`${process.env.API_URL || "http://localhost:6000"}/profile`);
  return new Promise((resolve) => {
    const req = http.get(
      url,
      {
        headers: { "x-think-tank-user": username, "x-internal-key": process.env.INTERNAL_API_KEY || "" },
        timeout: 5000,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode === 401 ? false : res.statusCode === 200 ? true : null);
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", () => resolve(null));
  });
}

// Swap a stored device token for fresh login cookies (see auth-token.ts).
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const username = typeof body.device === "string" ? await verifyDeviceToken(body.device) : null;
  if (!username) return NextResponse.json({ error: "Invalid" }, { status: 401 });
  // A saved token can outlive its account name (renamed or removed). Restoring it
  // would sign the device into nobody and bounce it off the login page for good.
  const exists = await accountExists(username);
  if (exists === false) return NextResponse.json({ error: "Invalid" }, { status: 401 });
  // Server unreachable: keep the token and let the device try again later.
  if (exists === null) return NextResponse.json({ error: "Unavailable" }, { status: 503 });
  const isHttps = requestIsHttps(request.headers, request.nextUrl);
  const jar = await cookies();
  jar.set(AUTH_COOKIE, await issueToken(username), cookieOptions(isHttps, true));
  jar.set(USER_COOKIE, username, cookieOptions(isHttps, false));
  return NextResponse.json({ username, device: await issueDeviceToken(username) });
}
