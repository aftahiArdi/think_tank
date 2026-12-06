import { NextRequest, NextResponse } from "next/server";
import { captureAuthorization } from "@/lib/capture-auth";
import {
  AUTH_COOKIE,
  USER_COOKIE,
  cookieOptions,
  issueToken,
  requestIsHttps,
  verifyToken,
} from "@/lib/auth-token";

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (
    captureAuthorization(request, pathname) ||
    pathname.startsWith("/login") ||
    pathname.startsWith("/api/auth") ||
    pathname === "/install" ||
    pathname === "/about" ||
    pathname === "/about/prompts" ||
    // Public note links: /s/<22-char token>[/m|c/<n>]. The page and files
    // check the token on the server; nothing else under /s/ exists.
    /^\/s\/[A-Za-z0-9_-]{22}(\/[mcd]\/\d{1,4})?$/.test(pathname) ||
    pathname.startsWith("/shots/") ||
    pathname.startsWith("/splash/") ||
    pathname.startsWith("/themes/") ||
    pathname === "/manifest.json" ||
    pathname === "/sw.js" ||
    pathname === "/icon.svg" ||
    pathname.startsWith("/icon-") ||
    pathname === "/apple-touch-icon.png"
  ) {
    return NextResponse.next();
  }

  const token = request.cookies.get(AUTH_COOKIE);
  const verified = token ? await verifyToken(token.value) : null;

  if (!verified) {
    // API callers get a status they can act on, not a redirect to an HTML page.
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    return NextResponse.redirect(new URL("/login", request.url));
  }

  // Inject username into request headers — readable by /api/flask/[...path]/route.ts.
  // set() replaces anything the client sent under this name, and the internal
  // key header is dropped so a browser can never supply either itself.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-think-tank-user", verified.username);
  requestHeaders.delete("x-internal-key");

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });

  if (verified.needsUpgrade) {
    // Legacy cookie, or a day+ old one: renew both cookies so an active user's
    // session keeps sliding forward and never expires underneath them.
    const isHttps = requestIsHttps(request.headers, request.nextUrl);
    response.cookies.set(AUTH_COOKIE, await issueToken(verified.username), cookieOptions(isHttps, true));
    response.cookies.set(USER_COOKIE, verified.username, cookieOptions(isHttps, false));
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
