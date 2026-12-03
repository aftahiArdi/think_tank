import { NextRequest, NextResponse } from "next/server";
import { AUTH_COOKIE, verifyToken } from "@/lib/auth-token";
import { flaskAuth, googleConfigured } from "@/lib/google-auth";

// The signed-in user's Google link: read it, or remove it.
async function handle(request: NextRequest, method: "GET" | "DELETE") {
  const cookie = request.cookies.get(AUTH_COOKIE);
  const session = cookie ? await verifyToken(cookie.value) : null;
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const res = await flaskAuth(method, method === "GET" ? "status" : "link", { user: session.username });
  return NextResponse.json({ ...res.data, configured: googleConfigured() }, { status: res.status });
}

export const GET = (request: NextRequest) => handle(request, "GET");
export const DELETE = (request: NextRequest) => handle(request, "DELETE");
