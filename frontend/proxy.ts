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

// Files are forwarded straight to Flask with a rewrite instead of through the
// /api/flask route: a route handler's response loses its Content-Length in this
// Next version, and iPhone Safari won't play audio without it.
function backend(path: string, headers: Headers) {
  headers.delete("x-internal-key");
  headers.delete("x-think-tank-user");
  headers.delete("x-think-tank-public");
  headers.delete("authorization");
  headers.set("x-internal-key", process.env.INTERNAL_API_KEY || "");
  const base = process.env.API_URL || "http://localhost:6000";
  return { url: new URL(path, base), headers };
}

const PUBLIC_FILE = /^\/s\/([A-Za-z0-9_-]{22})\/([mcd])\/(\d{1,4})$/;

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  const shared = request.method === "GET" || request.method === "HEAD" ? PUBLIC_FILE.exec(pathname) : null;
  if (shared) {
    const what = { m: "media", c: "cover", d: "mp3" }[shared[2] as "m" | "c" | "d"];
    const w = request.nextUrl.searchParams.get("w");
    const query = what === "media" && (w === "240" || w === "1080") ? `?w=${w}` : "";
    const { url, headers } = backend(`/public/${shared[1]}/${what}/${Number(shared[3])}${query}`, new Headers(request.headers));
    headers.set("x-think-tank-public", "1");
    return NextResponse.rewrite(url, { request: { headers } });
  }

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

  if ((request.method === "GET" || request.method === "HEAD") && pathname.startsWith("/api/flask/uploads/")
      && !request.nextUrl.search) {
    const { url, headers } = backend(pathname.replace(/^\/api\/flask/, ""), new Headers(request.headers));
    headers.set("x-think-tank-user", verified.username);
    const rewritten = NextResponse.rewrite(url, { request: { headers } });
    if (verified.needsUpgrade) {
      const isHttps = requestIsHttps(request.headers, request.nextUrl);
      rewritten.cookies.set(AUTH_COOKIE, await issueToken(verified.username), cookieOptions(isHttps, true));
      rewritten.cookies.set(USER_COOKIE, verified.username, cookieOptions(isHttps, false));
    }
    return rewritten;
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
