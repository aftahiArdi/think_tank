import { NextRequest, NextResponse } from "next/server";
import { requestIsHttps } from "@/lib/auth-token";
import { FLOW_COOKIE, googleConfigured, publicUrl, startFlow } from "@/lib/google-auth";

// GET /api/auth/google?mode=login|link : send the browser to Google.
export async function GET(request: NextRequest) {
  const mode = request.nextUrl.searchParams.get("mode") === "link" ? "link" : "login";
  if (!googleConfigured()) return NextResponse.redirect(`${publicUrl()}/login?error=google_off`);

  // The flow cookie must live on the same host Google redirects back to.
  const host = request.headers.get("host");
  if (host !== new URL(publicUrl()).host) {
    return NextResponse.redirect(`${publicUrl()}/api/auth/google?mode=${mode}`);
  }

  const { flow, url } = startFlow(mode);
  const response = NextResponse.redirect(url);
  response.cookies.set(FLOW_COOKIE, JSON.stringify(flow), {
    httpOnly: true,
    sameSite: "lax",
    secure: requestIsHttps(request.headers, request.nextUrl) || publicUrl().startsWith("https:"),
    maxAge: 600,
    path: "/api/auth/google",
  });
  return response;
}
