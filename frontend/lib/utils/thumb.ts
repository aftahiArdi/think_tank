const UPLOADS = "/api/flask/uploads/";
const RESIZABLE = /\.(jpe?g|png|webp|gif)$/i;

/** 240 = 80px cards at 3x. 1080 = full phone width. Must match THUMB_WIDTHS in app.py. */
export type ThumbWidth = 240 | 1080;

/**
 * URL of a server-resized WebP copy of an uploaded image (~10–60 KB instead of
 * the ~650 KB original). Anything that isn't a resizable upload is returned
 * unchanged; the server also falls back to the original if resizing fails.
 */
export function thumbUrl(url: string, width: ThumbWidth): string {
  if (!url.startsWith(UPLOADS) || url.startsWith(UPLOADS + "avatars/")) return url;
  const path = url.slice(UPLOADS.length);
  if (!RESIZABLE.test(path)) return url;
  // Old thumbnail URLs may still be in the browser's long-lived HTTP cache.
  return `${UPLOADS}thumb/${width}/${path}?v=2`;
}

/** Start fetching an image before it's on screen (e.g. on tap, before navigation). */
export function preloadImage(url: string) {
  if (typeof window === "undefined") return;
  const img = new Image();
  img.decoding = "async";
  img.src = url;
}
