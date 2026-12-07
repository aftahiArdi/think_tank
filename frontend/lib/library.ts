// Pure helpers for the Library tab (library.py on the server). No DOM, so
// verify/test-library.ts can check them.
import { coverUrl, fileExtension, isVoiceMemo, musicKeys, trackInfo, uniqueAttachments } from "./media";

export const LIBRARY_TYPES = [
  { key: "audio", label: "Audio" },
  { key: "youtube", label: "YouTube" },
  { key: "spotify", label: "Spotify" },
  { key: "links", label: "Links" },
  { key: "video", label: "Video" },
  { key: "image", label: "Images" },
  { key: "file", label: "Files" },
] as const;

export type LibraryType = (typeof LIBRARY_TYPES)[number]["key"];

export interface MediaItem {
  kind: "media";
  id: number;
  idea_id: number;
  filename: string;
  original_name: string;
  media_type: "image" | "sketch" | "video" | "audio" | "file";
  file_size: number;
  timestamp: string;
  snippet: string;
  url: string;
  cover?: string | null;
  cover_palette?: string[] | null;
}

export interface LinkItem {
  kind: "link";
  idea_id: number;
  url: string;
  timestamp: string;
  snippet: string;
  /** The note's text and audio: on the first YouTube or Spotify link of a note. */
  content?: string;
  media?: { id: number; filename: string; media_type: "audio"; file_size: number; url: string }[];
}

export type LibraryItem = MediaItem | LinkItem;
export interface LibraryPage { items: LibraryItem[]; next: string | null }

export function libraryUrl(type: LibraryType, q: string, before?: string | null): string {
  const params = new URLSearchParams({ type });
  if (q.trim()) params.set("q", q.trim());
  if (before) params.set("before", before);
  return `/api/flask/library?${params}`;
}

/** A player.ts Track (not imported: its "@/" paths don't resolve in verify/). */
export function toTrack(item: MediaItem) {
  const info = isVoiceMemo(item)
    ? { title: "Voice memo", artist: item.timestamp.slice(0, 10), key: null }
    : trackInfo(item.filename);
  return {
    src: item.url,
    title: info.title,
    artist: info.artist,
    artwork: item.cover || (info.key ? coverUrl(item.filename) : null),
    palette: (item.cover_palette ?? null) as string[] | null,
    ideaId: item.idea_id,
  };
}

/** What plays after `item`: the loaded songs. A voice memo plays alone. */
export function audioQueue(items: MediaItem[], item: MediaItem) {
  return (isVoiceMemo(item) ? [item] : uniqueAttachments(items.filter((m) => !isVoiceMemo(m)))).map(toTrack);
}

export type ViewMode = "list" | "grid";

export function defaultView(type: LibraryType): ViewMode {
  return type === "image" || type === "video" ? "grid" : "list";
}

/** `stored` is the saved JSON of {type: view}; anything unreadable is ignored. */
export function readView(type: LibraryType, stored: string | null): ViewMode {
  try {
    const view = JSON.parse(stored ?? "{}")?.[type];
    if (view === "list" || view === "grid") return view;
  } catch { /* not ours */ }
  return defaultView(type);
}

export function searchPlaceholder(type: LibraryType): string {
  const label = LIBRARY_TYPES.find((t) => t.key === type)!.label;
  return `Search ${type === "youtube" || type === "spotify" ? label : label.toLowerCase()}`;
}

/** The note's downloaded copy of the song at `url`, if there is one. */
export function songFor<T extends { filename: string }>(url: string, audio: T[]): T | null {
  const keys = musicKeys(url);
  const matches = audio.filter((m) => { const key = trackInfo(m.filename).key; return !!key && keys.includes(key); });
  return matches.find((m) => fileExtension(m.filename) === "mp3") ?? matches[0] ?? null;
}
