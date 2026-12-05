import { NextRequest, NextResponse } from "next/server";
import { AUTH_COOKIE, verifyToken } from "@/lib/auth-token";

export async function GET(request: NextRequest) {
  const token = request.cookies.get(AUTH_COOKIE);
  const username = token ? (await verifyToken(token.value))?.username : undefined;
  if (!username) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  return NextResponse.json({ username });
}
