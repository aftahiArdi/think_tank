import { NextRequest } from "next/server";
import http from "node:http";
import { Readable } from "node:stream";
import { AUTH_COOKIE, verifyToken } from "@/lib/auth-token";
import { captureAuthorization } from "@/lib/capture-auth";

// Uploads: media, and documents (always served as octet-stream downloads).
const BINARY_CONTENT_TYPE = /^((image|video|audio)\/|application\/(octet-stream|zip))/;

async function proxy(req: NextRequest) {
  const apiUrl = process.env.API_URL || "http://localhost:6000";
  const path = req.nextUrl.pathname.replace(/^\/api\/flask/, "");
  const url = `${apiUrl}${path}${req.nextUrl.search}`;

  const headers: Record<string, string> = {};
  const ct = req.headers.get("content-type");
  if (ct) headers["content-type"] = ct;

  const authorization = captureAuthorization(req, req.nextUrl.pathname);
  if (authorization) {
    // Flask validates this credential and resolves its account.
    headers.authorization = authorization;
  } else {
    const token = req.cookies.get(AUTH_COOKIE);
    const user = token ? (await verifyToken(token.value))?.username : undefined;
    if (!user) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    headers["x-think-tank-user"] = user;
    headers["x-internal-key"] = process.env.INTERNAL_API_KEY || "";
  }

  const cl = req.headers.get("content-length");
  if (cl) headers["content-length"] = cl;

  // Forward range headers — required for video seeking (206 Partial Content)
  const range = req.headers.get("range");
  if (range) headers["range"] = range;
  const ifRange = req.headers.get("if-range");
  if (ifRange) headers["if-range"] = ifRange;

  const hasBody = req.method !== "GET" && req.method !== "HEAD" && req.body !== null;

  const parsed = new URL(url);

  return new Promise<Response>((resolve, reject) => {
    const upstream = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method: req.method,
        headers,
        // A fresh connection per request. Node's shared pool reuses idle sockets
        // for up to 5s but gunicorn closes them after 2s; a request that lands on
        // a closing one dies with "socket hang up" (seen as "Failed to update star").
        agent: false,
      },
      (res) => {
        const responseHeaders = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (v && k !== "transfer-encoding") responseHeaders.set(k, String(v));
        }

        const contentType = (res.headers["content-type"] as string) || "";
        const status = res.statusCode || 500;

        // These statuses can't carry a body; new Response() throws if given one.
        if (status === 204 || status === 205 || status === 304) {
          res.resume();
          resolve(new Response(null, { status, headers: responseHeaders }));
          return;
        }

        // Audio is sent whole with its length: iPhone Safari won't play audio
        // streamed without a Content-Length (especially files whose index sits
        // at the end, which it reads with a jump). Range requests keep it small.
        const length = Number(res.headers["content-length"] || 0);
        if (contentType.startsWith("audio/") && length > 0 && length <= 64 * 1024 * 1024) {
          const parts: Buffer[] = [];
          res.on("data", (c: Buffer) => parts.push(c));
          res.on("end", () => {
            responseHeaders.set("cache-control", "private, no-store");
            const body = Buffer.concat(parts);
            responseHeaders.set("content-length", String(body.length));
            resolve(new Response(new Uint8Array(body), { status, headers: responseHeaders }));
          });
          res.on("error", reject);
          return;
        }

        if (BINARY_CONTENT_TYPE.test(contentType)) {
          responseHeaders.set("cache-control", "private, no-store");
          if (contentType.startsWith("application/zip")) {
            resolve(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, {
              status: res.statusCode || 500, headers: responseHeaders,
            }));
            return;
          }

          // Stream binary content (images, video, audio) — no buffering.
          // The browser often walks away mid-file (a seek, leaving the page);
          // then the stream is cancelled and Flask's response is dropped.
          // Without `cancel` and the `done` guard, the next chunk was pushed
          // into a closed stream, an uncaughtException in the server.
          let done = false;
          const stream = new ReadableStream({
            start(controller) {
              res.on("data", (chunk: Buffer) => {
                if (done) return;
                try {
                  controller.enqueue(new Uint8Array(chunk));
                } catch {
                  done = true;
                  res.destroy();
                }
              });
              res.on("end", () => {
                if (done) return;
                done = true;
                try { controller.close(); } catch { /* already closed */ }
              });
              res.on("error", (err) => {
                if (done) return;
                done = true;
                try { controller.error(err); } catch { /* already closed */ }
              });
            },
            cancel() {
              done = true;
              res.destroy();
            },
          });
          resolve(
            new Response(stream, {
              status: res.statusCode || 500,
              headers: responseHeaders,
            })
          );
        } else {
          // Buffer JSON/text responses (small, safe to collect)
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            // Next compresses this itself. Don't set content-encoding here: 16.5.0
            // drops the header and gzips again, which the browser can't read.
            resolve(
              new Response(new Uint8Array(Buffer.concat(chunks)), {
                status: res.statusCode || 500,
                headers: responseHeaders,
              })
            );
          });
        }

        res.on("error", reject);
      }
    );

    upstream.on("error", reject);
    if (hasBody && req.body) {
      // Stream request body directly — no in-memory buffering (required for large video uploads)
      Readable.fromWeb(req.body as import("node:stream/web").ReadableStream<Uint8Array>).pipe(upstream);
    } else {
      upstream.end();
    }
  });
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
