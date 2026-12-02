import { NextRequest, NextResponse } from "next/server";
import { AUTH_COOKIE, issueDeviceToken, verifyToken } from "@/lib/auth-token";

// A fresh device token for whoever is signed in (cookie). The app calls this
// about once a day so the stored token keeps sliding forward too.
export async function GET(request: NextRequest) {
  const cookie = request.cookies.get(AUTH_COOKIE);
  const verified = cookie ? await verifyToken(cookie.value) : null;
  if (!verified) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ device: await issueDeviceToken(verified.username) });
}
