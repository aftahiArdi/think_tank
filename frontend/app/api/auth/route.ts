import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import http from "node:http";
import {
  AUTH_COOKIE,
  USER_COOKIE,
  cookieOptions,
  issueDeviceToken,
  issueToken,
  requestIsHttps,
} from "@/lib/auth-token";

const API_URL = process.env.API_URL || "http://localhost:6000";

function httpPost(url: string, body: string): Promise<{ status: number; data: string }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          "X-Internal-Key": process.env.INTERNAL_API_KEY || "",
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode || 500, data: Buffer.concat(chunks).toString() })
        );
      }
    );
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

export async function POST(request: NextRequest) {
  const body = await request.json();
  const username = (body.username || "").trim().toLowerCase();
  const password = body.password || "";

  if (!username || !password) {
    return NextResponse.json({ error: "Missing username or password" }, { status: 400 });
  }

  const res = await httpPost(
    `${API_URL}/auth/login`,
    JSON.stringify({ username, password })
  );

  if (res.status === 429) {
    return NextResponse.json(
      { error: "Too many attempts. Try again in a few minutes." },
      { status: 429 },
    );
  }
  if (res.status !== 200) {
    return NextResponse.json({ error: "Invalid credentials" }, { status: 401 });
  }

  const isHttps = requestIsHttps(request.headers, request.nextUrl);
  const jar = await cookies();

  jar.set(AUTH_COOKIE, await issueToken(username), cookieOptions(isHttps, true));

  // Non-HttpOnly: JS-readable username for client-side biometric key scoping.
  // Not a secret — the real auth token stays HttpOnly.
  jar.set(USER_COOKIE, username, cookieOptions(isHttps, false));

  return NextResponse.json({ success: true, device: await issueDeviceToken(username) });
}
