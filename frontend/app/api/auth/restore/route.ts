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

// Swap a stored device token for fresh login cookies (see auth-token.ts).
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const username = typeof body.device === "string" ? await verifyDeviceToken(body.device) : null;
  if (!username) return NextResponse.json({ error: "Invalid" }, { status: 401 });
  const isHttps = requestIsHttps(request.headers, request.nextUrl);
  const jar = await cookies();
  jar.set(AUTH_COOKIE, await issueToken(username), cookieOptions(isHttps, true));
  jar.set(USER_COOKIE, username, cookieOptions(isHttps, false));
  return NextResponse.json({ username, device: await issueDeviceToken(username) });
}
