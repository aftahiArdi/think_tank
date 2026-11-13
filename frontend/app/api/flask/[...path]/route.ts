import { NextRequest } from "next/server";
import http from "node:http";
import { Readable } from "node:stream";
import zlib from "node:zlib";
import { promisify } from "node:util";

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

// JSON below this size isn't worth the CPU to compress.
const COMPRESS_MIN_BYTES = 1024;

/** Compress a buffered JSON/text body for the phone. Feed pages shrink ~4-5x,
 *  which matters far more over cellular than the ~1 ms it costs here. */
async function maybeCompress(
  body: Buffer,
  acceptEncoding: string,
  headers: Headers,
): Promise<Buffer> {
  if (body.length < COMPRESS_MIN_BYTES || headers.has("content-encoding")) return body;
  let out: Buffer;
  if (/\bbr\b/.test(acceptEncoding)) {
    out = await brotli(body, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
    });
    headers.set("content-encoding", "br");
  } else if (/\bgzip\b/.test(acceptEncoding)) {
    out = await gzip(body, { level: 6 });
    headers.set("content-encoding", "gzip");
  } else {
    return body;
  }
  headers.set("content-length", String(out.length));
  headers.append("vary", "accept-encoding");
  return out;
}

const BINARY_CONTENT_TYPE = /^(image|video|audio)\//;

async function proxy(req: NextRequest) {
  const apiUrl = process.env.API_URL || "http://localhost:6000";
  const path = req.nextUrl.pathname.replace(/^\/api\/flask/, "");
  const url = `${apiUrl}${path}${req.nextUrl.search}`;

  const headers: Record<string, string> = {};
  const ct = req.headers.get("content-type");
  if (ct) headers["content-type"] = ct;

  // Forward user identity injected by middleware
  const user = req.headers.get("x-think-tank-user");
  if (!user) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  headers["x-think-tank-user"] = user;
  // Proves to Flask that this request came through the cookie check in proxy.ts.
  headers["x-internal-key"] = process.env.INTERNAL_API_KEY || "";

  const cl = req.headers.get("content-length");
  if (cl) headers["content-length"] = cl;

  // Forward range headers — required for video seeking (206 Partial Content)
  const range = req.headers.get("range");
  if (range) headers["range"] = range;
  const ifRange = req.headers.get("if-range");
  if (ifRange) headers["if-range"] = ifRange;

  const acceptEncoding = req.headers.get("accept-encoding") || "";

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
      },
      (res) => {
        const responseHeaders = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (v && k !== "transfer-encoding") responseHeaders.set(k, String(v));
        }

        const contentType = (res.headers["content-type"] as string) || "";

        if (BINARY_CONTENT_TYPE.test(contentType)) {
          // Long-lived cache: uploads are immutable (ideaId-prefixed filenames never reuse).
          // "private": media is per-user, so only the browser may cache it.
          responseHeaders.set("cache-control", "private, max-age=31536000, immutable");
          // Remove Next.js RSC vary headers — they fragment the browser media cache
          responseHeaders.delete("vary");

          // Stream binary content (images, video) — no buffering
          const stream = new ReadableStream({
            start(controller) {
              res.on("data", (chunk: Buffer) =>
                controller.enqueue(new Uint8Array(chunk))
              );
              res.on("end", () => controller.close());
              res.on("error", (err) => controller.error(err));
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
            maybeCompress(Buffer.concat(chunks), acceptEncoding, responseHeaders)
              .then((body) =>
                resolve(
                  new Response(new Uint8Array(body), {
                    status: res.statusCode || 500,
                    headers: responseHeaders,
                  })
                )
              )
              .catch(reject);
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
