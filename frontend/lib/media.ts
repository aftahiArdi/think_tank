// Pure helpers for attachments: what a file is, what to call it, and which
// links in a note are songs. No DOM, so verify/test-media.ts can check them.

/** Same list as DOCUMENT_EXTS in app.py. These are only ever downloaded. */
export const DOCUMENT_EXTS = [
  "pdf", "md", "markdown", "txt", "rtf", "csv", "tsv", "json",
  "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp",
  "pages", "numbers", "key", "epub", "zip", "7z",
];
export const AUDIO_EXTS = ["m4a", "mp3", "wav", "flac", "aac", "ogg", "opus", "aif", "aiff"];
const HEIC_EXTS = ["heic", "heif"];

/** For <input accept>: iOS greys out anything not listed. */
export const ATTACH_ACCEPT = [
  "audio/*",
  ...AUDIO_EXTS.map((e) => `.${e}`),
  ...DOCUMENT_EXTS.map((e) => `.${e}`),
].join(",");

export type AttachmentKind = "image" | "video" | "audio" | "file";

/** The stored name of an attachment, from `filename` or else its upload URL
 *  (".../uploads/aardi/3100_demo5.m4a"). Never throws. */
export function mediaName(m: { filename?: string | null; url?: string | null }): string {
  return m.filename || (m.url ? decodeURIComponent(m.url.split("?")[0]) : "");
}

// These helpers take data from the server, so they accept a missing name and
// return something blank rather than throw: one odd file must not take down a
// whole page.
export function fileExtension(name: string | null | undefined): string {
  name = name ?? "";
  const base = name.slice(name.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

/** What an attachment would be stored as, or null if it can't be attached. The
 *  extension wins for documents, so a PDF labelled as an image stays a PDF. */
export function attachmentKind(file: { name: string; type: string }): AttachmentKind | null {
  const ext = fileExtension(file.name);
  if (DOCUMENT_EXTS.includes(ext)) return "file";
  if (file.type.startsWith("image/") || (!file.type && HEIC_EXTS.includes(ext))) return "image";
  if (file.type.startsWith("video/")) return "video";
  if (file.type.startsWith("audio/") || AUDIO_EXTS.includes(ext)) return "audio";
  return null;
}

/** "aardi/1307_Lecture_notes.pdf" -> "Lecture notes.pdf" (uploads are stored as
 *  <user>/<idea id>_<name with spaces made underscores>). */
export function displayName(filename: string | null | undefined): string {
  filename = filename ?? "";
  const base = filename.slice(filename.lastIndexOf("/") + 1).replace(/^\d+_/, "");
  return base.replace(/_+/g, " ").trim();
}

const SONG_SUFFIX = /\.(yt|sp)-([A-Za-z0-9_-]+)\.(?:mp3|m4a)$/;

export interface TrackInfo {
  title: string;
  artist: string | null;
  /** "yt:<id>" / "sp:<id>" for songs downloaded from a link, else null. */
  key: string | null;
}

/** Title and artist from a stored audio filename. Downloads are saved as
 *  "Artist - Title.<source>-<id>.<format>"; an uploaded mix keeps its own name. */
export function trackInfo(filename: string | null | undefined): TrackInfo {
  filename = filename ?? "";
  const base = filename.slice(filename.lastIndexOf("/") + 1).replace(/^\d+_/, "");
  const song = SONG_SUFFIX.exec(base);
  const stem = song ? base.slice(0, song.index) : base.replace(/\.[A-Za-z0-9]+$/, "");
  const text = stem.replace(/_+/g, " ").replace(/\s+/g, " ").trim();
  const key = song ? `${song[1]}:${song[2]}` : null;
  const split = text.indexOf(" - ");
  if (split > 0) {
    return { artist: text.slice(0, split).trim(), title: text.slice(split + 3).trim(), key };
  }
  return { title: text || "Untitled", artist: null, key };
}

/** Show one copy of a linked song per note, preferring an existing MP3. */
export function uniqueAttachments<T extends {
  filename?: string | null;
  url?: string | null;
  media_type: string;
  idea_id?: number;
}>(items: readonly T[]): T[] {
  const unique: T[] = [];
  const positions = new Map<string, number>();
  for (const item of items) {
    const name = mediaName(item);
    const song = item.media_type === "audio" ? trackInfo(name).key : null;
    if (song) {
      const key = `${item.idea_id ?? ""}:${song}`;
      const previous = positions.get(key);
      if (previous !== undefined) {
        if (fileExtension(name) === "mp3" && fileExtension(mediaName(unique[previous])) !== "mp3") unique[previous] = item;
        continue;
      }
      positions.set(key, unique.length);
    }
    unique.push(item);
  }
  return unique;
}

export function isVoiceMemo(m: { filename?: string | null; url?: string | null; media_type: string }): boolean {
  return m.media_type === "audio" && /(^|\/)\d+_voice-memo\.[a-z0-9]+$/i.test(mediaName(m));
}

// Mirrors track_keys in music.py: YouTube video links (www, m, music, youtu.be)
// and Spotify track links, hosts matched exactly.
const SONG_LINK =
  /https:\/\/(?:(?:(?:www|m|music)\.)?youtube\.com\/watch\?([^\s<>"]*)|youtu\.be\/([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])|open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]{22})(?![A-Za-z0-9]))/gi;
const VIDEO_ID = /(?:^|&)v=([A-Za-z0-9_-]{11})(?=&|$|#)/;

export function musicKeys(text: string): string[] {
  const out: string[] = [];
  for (const m of (text || "").matchAll(SONG_LINK)) {
    let key: string | null = null;
    if (m[3]) key = `sp:${m[3]}`;
    else if (m[2]) key = `yt:${m[2]}`;
    else {
      const v = VIDEO_ID.exec(m[1]);
      if (v) key = `yt:${v[1]}`;
    }
    if (key && !out.includes(key)) out.push(key);
  }
  return out;
}

export function musicPlaylistKey(text: string): string | null {
  for (const candidate of text.matchAll(/https:\/\/[^\s<>"']+/gi)) {
    try {
      const url = new URL(candidate[0].replace(/[.,;:!?)]*$/, ""));
      if (["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"].includes(url.hostname)) {
        const id = url.searchParams.get("list") ?? "";
        if (/^\/playlist\/?$/.test(url.pathname) && /^[a-zA-Z0-9_-]{10,120}$/.test(id)) return `yt:${id}`;
      }
      if (url.hostname === "open.spotify.com") {
        const match = url.pathname.match(/^\/(?:intl-[a-z-]+\/)?(playlist|album)\/([a-zA-Z0-9]{22})\/?$/);
        if (match) return `${match[1] === "album" ? "sp-album" : "sp"}:${match[2]}`;
      }
    } catch { /* Ignore malformed URLs within note text. */ }
  }
  return null;
}

export function hasMusicPlaylist(text: string): boolean {
  return musicPlaylistKey(text) !== null;
}

export function musicPlaylistPage(ideaId: number, key: string): string {
  return `/library/playlist/${ideaId}?${new URLSearchParams({ key })}`;
}

/** Where the server keeps a downloaded song's cover. Same access rule as the
 *  song; never a Google or Spotify URL, so they can't see who listens. */
export function coverUrl(songFilename: string): string {
  return `/api/flask/music/cover/${songFilename.split("/").map(encodeURIComponent).join("/")}`;
}

/** Colours for a song with no cover: the same hues as its title tile. */
export function titleColours(title: string): string[] {
  let h = 0;
  for (let i = 0; i < title.length; i++) h = (Math.imul(31, h) + title.charCodeAt(i)) | 0;
  const hue = Math.abs(h) % 360;
  return [`hsl(${hue} 55% 42%)`, `hsl(${(hue + 40) % 360} 60% 30%)`, `hsl(${(hue + 320) % 360} 50% 38%)`, `hsl(${(hue + 20) % 360} 45% 22%)`];
}

/** Decimal units, like Finder and the Files app. */
export function formatBytes(n: number): string {
  if (n < 1000) return `${n} B`;
  if (n < 1e6) return `${Math.round(n / 1e3)} KB`;
  if (n < 1e9) return `${(n / 1e6).toFixed(1)} MB`;
  return `${(n / 1e9).toFixed(2)} GB`;
}

/** Where next/previous goes in a queue. Like Apple Music, "previous" more than
 *  3 seconds into a song restarts it. null: nothing after the last song. */
export function skipTarget(
  dir: "next" | "prev",
  index: number,
  length: number,
  currentTime: number,
): { index: number; restart: true } | null {
  if (dir === "prev") {
    return { index: currentTime > 3 || index === 0 ? index : index - 1, restart: true };
  }
  return index + 1 < length ? { index: index + 1, restart: true } : null;
}

/** `next` if it is `current` with more on the end (the same list, further
 *  loaded), else null: some other queue is playing and is left alone. */
export function extendedQueue<T extends { src: string }>(current: T[], next: T[]): T[] | null {
  if (!current.length || next.length <= current.length) return null;
  return current.every((t, i) => next[i].src === t.src) ? next : null;
}
