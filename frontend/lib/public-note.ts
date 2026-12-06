import http from "node:http";

// Server-side access to a public note (public_links.py). Only this server
// talks to Flask: it adds the internal key and the public marker, so the
// browser can't reach /public/* itself.

export const PUBLIC_TOKEN = /^[A-Za-z0-9_-]{22}$/;

export type PublicMedia = {
  id: number;
  kind: "image" | "video" | "song" | "voice" | "file";
  name: string;
  size: number | null;
  title?: string;
  artist?: string | null;
  cover?: boolean;
};
export type PublicNote = {
  content: string;
  timestamp: string;
  media: PublicMedia[];
  thread: { content: string; timestamp: string; depth: number }[];
};

function request(path: string, extra: Record<string, string> = {}) {
  const base = new URL(process.env.API_URL || "http://localhost:6000");
  return new Promise<http.IncomingMessage | null>((resolve) => {
    const req = http.get({
      hostname: base.hostname, port: base.port, path, agent: false,
      headers: { "X-Internal-Key": process.env.INTERNAL_API_KEY || "", "X-Think-Tank-Public": "1", ...extra },
      timeout: 10_000,
    }, resolve);
    req.on("error", () => resolve(null));
    req.on("timeout", () => req.destroy());
  });
}

export async function loadPublicNote(token: string): Promise<PublicNote | null> {
  if (!PUBLIC_TOKEN.test(token)) return null;
  const res = await request(`/public/${token}`);
  if (!res || res.statusCode !== 200) { res?.resume(); return null; }
  const chunks: Buffer[] = [];
  for await (const chunk of res) chunks.push(chunk as Buffer);
  try { return JSON.parse(Buffer.concat(chunks).toString()) as PublicNote; } catch { return null; }
}

/** Stream one shared file (or song cover) back to the visitor, with Range
 *  support so audio and video can seek. */
export async function streamPublicFile(req: Request, token: string, index: string, what: "media" | "cover" | "mp3") {
  if (!PUBLIC_TOKEN.test(token) || !/^\d{1,4}$/.test(index)) return new Response("Not found", { status: 404 });
  const width = new URL(req.url).searchParams.get("w");
  const query = what === "media" && (width === "240" || width === "1080") ? `?w=${width}` : "";
  const extra: Record<string, string> = {};
  for (const h of ["range", "if-range"]) {
    const v = req.headers.get(h);
    if (v) extra[h] = v;
  }
  const res = await request(`/public/${token}/${what}/${Number(index)}${query}`, extra);
  if (!res || !res.statusCode || res.statusCode >= 400) {
    res?.resume();
    return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  }
  const headers = new Headers();
  for (const h of ["content-type", "content-length", "content-range", "accept-ranges", "content-disposition",
    "last-modified", "etag", "content-security-policy", "x-content-type-options"]) {
    const v = res.headers[h];
    if (v) headers.set(h, String(v));
  }
  headers.set("cache-control", "private, no-store");
  headers.set("x-robots-tag", "noindex, nofollow, noarchive");
  // Audio goes whole with its length; iPhone Safari won't play it otherwise.
  const length = Number(res.headers["content-length"] || 0);
  if (String(res.headers["content-type"] || "").startsWith("audio/") && length > 0 && length <= 64 * 1024 * 1024) {
    const parts: Buffer[] = [];
    for await (const c of res) parts.push(c as Buffer);
    const buf = Buffer.concat(parts);
    headers.set("content-length", String(buf.length));
    return new Response(new Uint8Array(buf), { status: res.statusCode, headers });
  }
  let done = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      res.on("data", (c: Buffer) => {
        if (done) return;
        try { controller.enqueue(new Uint8Array(c)); } catch { done = true; res.destroy(); }
      });
      res.on("end", () => { if (!done) { done = true; try { controller.close(); } catch { /* closed */ } } });
      res.on("error", (e) => { if (!done) { done = true; try { controller.error(e); } catch { /* closed */ } } });
    },
    cancel() { done = true; res.destroy(); },
  });
  return new Response(body, { status: res.statusCode, headers });
}
