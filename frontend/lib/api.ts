const API_BASE = "/api/flask";

async function handleResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Request failed: ${res.status}`);
  }
  return res.json();
}

export interface DateRange {
  from: string; // YYYY-MM-DD, inclusive
  to: string;   // YYYY-MM-DD, inclusive
}

export async function fetchIdeas(
  before?: string,
  limit: number = 50,
  range?: DateRange | null,
  tagId?: number | null,
  linksOnly = false,
) {
  const params = new URLSearchParams();
  if (before) params.set("before", before);
  params.set("limit", String(limit));
  // Only appended when a range is active, so ordinary feed requests stay
  // byte-identical to what they were before range mode existed.
  if (range) {
    params.set("from", range.from);
    params.set("to", range.to);
  }
  if (tagId != null) params.set("tag_id", String(tagId));
  if (linksOnly) params.set("links", "1");
  const res = await fetch(`${API_BASE}/ideas?${params.toString()}`);
  return handleResponse<{
    ideas: import("./types").Idea[];
    next_before: string | null;
    total?: number;
  }>(res);
}

/** Per-day idea counts across all history — powers the range picker's density dots. */
export async function fetchDayCounts() {
  const res = await fetch(`${API_BASE}/ideas/day-counts`);
  return handleResponse<{ counts: Record<string, number> }>(res);
}

export async function createIdea(
  content: string,
  categoryId?: number,
  location?: { latitude: number; longitude: number } | null,
  tagIds?: number[],
  prompt?: string,
) {
  const body: Record<string, unknown> = { content, category_id: categoryId };
  if (prompt) body.prompt = prompt;
  if (location) {
    body.latitude = location.latitude;
    body.longitude = location.longitude;
  }
  if (tagIds && tagIds.length > 0) body.tag_ids = tagIds;
  const res = await fetch(`${API_BASE}/ideas`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return handleResponse<{
    id: number;
    message: string;
    latitude: number | null;
    longitude: number | null;
    location_name: string | null;
  }>(res);
}

export async function fetchIdea(id: number) {
  const res = await fetch(`${API_BASE}/ideas/${id}`);
  return handleResponse<import("./types").Idea>(res);
}

export async function fetchRandomIdea(excludeHours: number = 24) {
  const res = await fetch(`${API_BASE}/ideas/random?exclude_hours=${excludeHours}`);
  return handleResponse<{ idea: import("./types").Idea | null }>(res);
}

export async function fetchOnThisDay() {
  const res = await fetch(`${API_BASE}/ideas/on-this-day`);
  return handleResponse<{ ideas: import("./types").Idea[] }>(res);
}

export async function fetchStarredIdeas() {
  const res = await fetch(`${API_BASE}/ideas/starred`);
  return handleResponse<{ ideas: import("./types").Idea[] }>(res);
}

export async function fetchStatsData() {
  const res = await fetch(`${API_BASE}/ideas/stats-data`);
  return handleResponse<{ ideas: import("./types").Idea[] }>(res);
}

export async function updateIdea(id: number, data: { content?: string; category_id?: number }) {
  const res = await fetch(`${API_BASE}/ideas/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  return handleResponse<{ message: string }>(res);
}

export async function deleteIdea(id: number) {
  const res = await fetch(`${API_BASE}/ideas/${id}`, { method: "DELETE" });
  return handleResponse<{ message: string }>(res);
}

export async function starIdea(id: number, starred: boolean): Promise<import("./types").Idea> {
  const res = await fetch(`${API_BASE}/ideas/${id}/star`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ starred }),
  });
  return handleResponse<import("./types").Idea>(res);
}

export async function searchIdeasText(query: string, limit = 50, tagId?: number | null, linksOnly = false) {
  const params = new URLSearchParams({ q: query, limit: String(limit) });
  if (tagId != null) params.set("tag_id", String(tagId));
  if (linksOnly) params.set("links", "1");
  const res = await fetch(`${API_BASE}/ideas/search?${params.toString()}`);
  return handleResponse<{ ideas: import("./types").Idea[]; total: number }>(res);
}

export async function uploadFile(ideaId: number, file: File) {
  const formData = new FormData();
  formData.append("idea_id", ideaId.toString());
  formData.append("file", file, file.name);
  const res = await fetch(`${API_BASE}/upload`, {
    method: "POST",
    body: formData,
  });
  return handleResponse<{ id: number; filename: string; url: string }>(res);
}

export function uploadFileWithProgress(
  ideaId: number,
  file: File,
  onProgress: (fraction: number) => void
): Promise<{ id: number; filename: string; url: string }> {
  return new Promise((resolve, reject) => {
    const formData = new FormData();
    formData.append("idea_id", ideaId.toString());
    formData.append("file", file, file.name);

    const xhr = new XMLHttpRequest();

    xhr.upload.addEventListener("progress", (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    });

    xhr.addEventListener("load", () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText));
        } catch {
          reject(new Error("Invalid response"));
        }
      } else {
        try {
          const body = JSON.parse(xhr.responseText);
          reject(new Error(body.error || `Request failed: ${xhr.status}`));
        } catch {
          reject(new Error(`Request failed: ${xhr.status}`));
        }
      }
    });

    xhr.addEventListener("error", () => reject(new Error("Network error")));
    xhr.addEventListener("abort", () => reject(new Error("Upload cancelled")));

    xhr.open("POST", `${API_BASE}/upload`);
    xhr.send(formData);
  });
}

export async function fetchIdeasByDate(date: string) {
  const res = await fetch(`${API_BASE}/ideas/by-date?date=${encodeURIComponent(date)}`);
  return handleResponse<{ ideas: import("./types").Idea[] }>(res);
}

export async function fetchCategories() {
  const res = await fetch(`${API_BASE}/categories`);
  return handleResponse<{ categories: import("./types").Category[] }>(res);
}

export async function createCategory(name: string, color: string) {
  const res = await fetch(`${API_BASE}/categories`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, color }),
  });
  return handleResponse<{ id: number; message: string }>(res);
}

export async function updateCategory(id: number, data: { name?: string; color?: string }) {
  const res = await fetch(`${API_BASE}/categories/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  return handleResponse<{ message: string }>(res);
}

export async function deleteCategory(id: number) {
  const res = await fetch(`${API_BASE}/categories/${id}`, { method: "DELETE" });
  return handleResponse<{ message: string }>(res);
}

export async function fetchFeed() {
  const res = await fetch(`${API_BASE}/feed`);
  return handleResponse<{ posts: import("./types").FeedPost[] }>(res);
}

export interface LeaderboardEntry {
  rank: number;
  username: string;
  display_name: string;
  avatar_url: string | null;
  words: number;
  notes: number;
  is_me: boolean;
}

export async function fetchLeaderboard() {
  const res = await fetch(`${API_BASE}/leaderboard`);
  return handleResponse<{ week_start: string; entries: LeaderboardEntry[] }>(res);
}

export async function shareIdea(ideaId: number) {
  const res = await fetch(`${API_BASE}/feed/share/${ideaId}`, { method: "POST" });
  return handleResponse<{ id: number }>(res);
}

export async function unshareIdea(ideaId: number) {
  const res = await fetch(`${API_BASE}/feed/share/${ideaId}`, { method: "DELETE" });
  return handleResponse<{ message: string }>(res);
}

export interface Profile {
  username: string;
  avatar_url: string | null;
  /** Name shown on the feed and leaderboard (the username when none is set). */
  display_name: string;
  /** ISO time the display name may next change, or null if it can change now. */
  display_name_next_change: string | null;
}

export async function fetchProfile() {
  const res = await fetch(`${API_BASE}/profile`);
  return handleResponse<Profile>(res);
}

/** Empty string goes back to showing the username. */
export async function saveDisplayName(displayName: string) {
  const res = await fetch(`${API_BASE}/profile/display_name`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ display_name: displayName }),
  });
  return handleResponse<Pick<Profile, "display_name" | "display_name_next_change">>(res);
}

/** A profile photo is only ever shown as a small circle, and a straight-from-camera
 *  file is slow to load and can be over the upload limit, so shrink it first. */
async function shrinkAvatar(file: File): Promise<File> {
  try {
    const { default: imageCompression } = await import("browser-image-compression");
    const small = await imageCompression(file, {
      maxWidthOrHeight: 1024,
      maxSizeMB: 0.5,
      fileType: "image/jpeg",
      useWebWorker: false, // the worker loads its script from a public CDN
    });
    return new File([small], "avatar.jpg", { type: "image/jpeg" });
  } catch {
    return file; // a format this browser can't decode (HEIC): the server converts it
  }
}

export async function uploadAvatar(original: File) {
  const file = await shrinkAvatar(original);
  const formData = new FormData();
  formData.append("file", file, file.name);
  const res = await fetch(`${API_BASE}/profile/avatar`, {
    method: "POST",
    body: formData,
  });
  return handleResponse<{ avatar_url: string }>(res);
}

export async function starFeedPost(ideaId: number) {
  const res = await fetch(`${API_BASE}/feed/star/${ideaId}`, { method: "POST" });
  return handleResponse<{ message: string }>(res);
}

export async function unstarFeedPost(ideaId: number) {
  const res = await fetch(`${API_BASE}/feed/star/${ideaId}`, { method: "DELETE" });
  return handleResponse<{ message: string }>(res);
}

export async function fetchStarredFeedPosts() {
  const res = await fetch(`${API_BASE}/feed/starred`);
  return handleResponse<{ posts: import("./types").FeedPost[] }>(res);
}

export async function fetchFeedIdea(ideaId: number) {
  const res = await fetch(`${API_BASE}/feed/ideas/${ideaId}`);
  return handleResponse<import("./types").FeedIdeaDetail>(res);
}

export async function logMood(mood_value: number, label: string) {
  const res = await fetch(`${API_BASE}/moods`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mood_value, label }),
  });
  return handleResponse<import("./types").Mood>(res);
}

export async function fetchMoods(days: number = 30) {
  const res = await fetch(`${API_BASE}/moods?days=${days}`);
  return handleResponse<import("./types").MoodHistory>(res);
}

export async function deleteMood(id: number) {
  const res = await fetch(`${API_BASE}/moods/${id}`, { method: "DELETE" });
  return handleResponse<{ ok: true }>(res);
}

// --- Tags ---

export async function listTags() {
  const res = await fetch(`${API_BASE}/tags`);
  return handleResponse<{ tags: import("./types").Tag[] }>(res);
}

export async function createTag(name: string, color?: string) {
  const res = await fetch(`${API_BASE}/tags`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, color }),
  });
  return handleResponse<import("./types").Tag>(res);
}

export async function updateTag(
  id: number,
  data: { name?: string; color?: string; sort_order?: number },
) {
  const res = await fetch(`${API_BASE}/tags/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  return handleResponse<{ message: string }>(res);
}

export async function deleteTag(id: number) {
  const res = await fetch(`${API_BASE}/tags/${id}`, { method: "DELETE" });
  return handleResponse<{ message: string }>(res);
}

/** Replaces the idea's entire tag set — the UI always knows the full desired state. */
export async function setIdeaTags(ideaId: number, tagIds: number[]) {
  const res = await fetch(`${API_BASE}/ideas/${ideaId}/tags`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tag_ids: tagIds }),
  });
  return handleResponse<{ tags: import("./types").Tag[] }>(res);
}

// --- Reflection: Rewind feed, reply threads, stats, monthly wrapped ---

export interface RewindItem {
  idea: import("./types").Idea;
  /** e.g. "3 months ago today"; empty for a random pick. */
  reason: string;
  reply_count: number;
  /** Set when this note is a time capsule that just opened (mark it seen). */
  capsule_id?: number;
}

export async function fetchRewind(opts: { first?: boolean; exclude?: number[]; limit?: number } = {}) {
  const params = new URLSearchParams();
  if (opts.first) params.set("first", "1");
  if (opts.limit) params.set("limit", String(opts.limit));
  if (opts.exclude?.length) params.set("exclude", opts.exclude.slice(-400).join(","));
  const res = await fetch(`${API_BASE}/ideas/rewind?${params.toString()}`);
  return handleResponse<{ items: RewindItem[]; exhausted: boolean }>(res);
}

/** Adds a location to a note saved without one; never replaces an existing one. */
export async function fillIdeaLocation(id: number, latitude: number, longitude: number) {
  const res = await fetch(`${API_BASE}/ideas/${id}/location`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ latitude, longitude }),
  });
  return handleResponse<{ filled: boolean }>(res);
}

export async function fetchThread(id: number) {
  const res = await fetch(`${API_BASE}/ideas/${id}/thread`);
  return handleResponse<{ parent: import("./types").Idea | null; replies: import("./types").Idea[] }>(res);
}

export interface StatsOverview {
  empty: boolean;
  today: string;
  total: number;
  total_words: number;
  since: string;
  active_days: number;
  avg_per_day: number;
  streak: number;
  longest_streak: number;
  weekly: {
    goal: number;
    streak: number;
    longest: number;
    this_week_days: string[];
    week_start: string;
    good_weeks: number;
    total_weeks: number;
  };
  this_week: number;
  last_week: number;
  /** date → [ideas, words], active days only */
  days: Record<string, [number, number]>;
  /** Monday = 0 */
  dow: number[];
  hours: number[];
  /** [weekday Monday=0][hour] */
  day_hour: number[][];
  types: Record<string, number>;
  best_month: { month: string; count: number };
  bursts: { count: number; max: number; avg: number };
  replies: number;
  prompts_answered: number;
}

export async function fetchStatsOverview() {
  const res = await fetch(`${API_BASE}/stats/overview`);
  return handleResponse<StatsOverview>(res);
}

export interface WrappedNote {
  id: number;
  timestamp: string;
  snippet: string;
  words: number;
}

export interface Wrapped {
  month: string;
  available: string[];
  is_current: boolean;
  previous: { ideas: number; words: number };
  empty: boolean;
  ideas?: number;
  words?: number;
  active_days?: number;
  days_in_month?: number;
  longest_run?: number;
  per_day?: Record<string, [number, number]>;
  busiest_day?: { date: string; ideas: number; words: number };
  top_weekday?: number;
  time_of_day?: "morning" | "afternoon" | "evening" | "night";
  mood?: { count: number; average: number; average_label: string; top_label: string | null } | null;
  top_tags?: { name: string; color: string; count: number }[];
  starred?: number;
  replies?: number;
  prompts_answered?: number;
  longest_note?: WrappedNote | null;
  first_note?: WrappedNote | null;
  last_note?: WrappedNote | null;
}

export async function fetchWrapped(month?: string) {
  const res = await fetch(`${API_BASE}/stats/wrapped${month ? `?month=${month}` : ""}`);
  return handleResponse<Wrapped>(res);
}

// --- Time capsules ---

export interface CapsuleList {
  /** Still sealed: dates only, the text never leaves the server. */
  sealed: { id: number; created_at: string; unlock_on: string }[];
  /** Opened and not read yet. */
  opened: { id: number; idea_id: number; created_at: string; unlock_on: string }[];
}

export async function createCapsule(content: string, unlockOn: string, prompt?: string) {
  const res = await fetch(`${API_BASE}/capsules`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content, unlock_on: unlockOn, prompt }),
  });
  return handleResponse<{ id: number; unlock_on: string }>(res);
}

export async function fetchCapsules() {
  const res = await fetch(`${API_BASE}/capsules`);
  return handleResponse<CapsuleList>(res);
}

export async function markCapsuleSeen(id: number) {
  const res = await fetch(`${API_BASE}/capsules/${id}/seen`, { method: "POST" });
  return handleResponse<{ ok: boolean }>(res);
}

// --- Notifications (ntfy) ---

export interface NotifySettings {
  server: string;
  topic: string | null;
  remind: boolean;
  /** Vancouver hour (0-23) for the daily nudge; null = the hour you usually write. */
  remind_hour: number | null;
}

export async function fetchNotifySettings() {
  const res = await fetch(`${API_BASE}/notify/settings`);
  return handleResponse<NotifySettings>(res);
}

export async function saveNotifySettings(body: { generate?: boolean; topic?: string | null; remind?: boolean; remind_hour?: number | null }) {
  const res = await fetch(`${API_BASE}/notify/settings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return handleResponse<NotifySettings>(res);
}

export async function testNotify() {
  const res = await fetch(`${API_BASE}/notify/test`, { method: "POST" });
  return handleResponse<{ ok: boolean }>(res);
}

// --- Songs from YouTube Music / Spotify links (music.py) ---

export type MusicFormat = "mp3" | "m4a";

export interface MusicPlaylist {
  key: string;
  source: "yt" | "sp";
  title: string | null;
  entries: { key: string; title: string; artwork: string | null }[] | null;
  entry_count: number | null;
  artwork: string | null;
  truncated: boolean;
  saved_count?: number;
  batch?: { status: "running" | "done" | "interrupted"; total: number; saved: number; failed: number; progress: number } | null;
}

export interface MusicTrack {
  key: string;
  format: MusicFormat;
  source: "yt" | "sp";
  status: "idle" | "queued" | "downloading" | "ready" | "error";
  progress: number;
  phase?: "finding" | "transferring" | "finishing";
  error?: string;
  url?: string;
  name?: string;
  title?: string | null;
  artist?: string | null;
  artwork?: string | null;
  palette?: string[] | null;
}

export async function fetchMusic(ideaId: number) {
  const res = await fetch(`${API_BASE}/ideas/${ideaId}/music`);
  return handleResponse<{ enabled: boolean; tracks: MusicTrack[]; playlists?: MusicPlaylist[]; left_today?: number; daily_limit?: number; /** Only the note's author can remove a download. */ can_remove?: boolean }>(res);
}

export async function loadMusicPlaylist(ideaId: number, key: string) {
  const res = await fetch(`${API_BASE}/ideas/${ideaId}/music/playlist`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key }),
  });
  return handleResponse<MusicPlaylist>(res);
}

export async function downloadMusicPlaylist(ideaId: number, key: string) {
  const res = await fetch(`${API_BASE}/ideas/${ideaId}/music/playlist-download`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key }),
  });
  return handleResponse<{ status: string }>(res);
}

export function musicPlaylistZipUrl(ideaId: number, key: string) {
  return `${API_BASE}/ideas/${ideaId}/music/playlist-zip?${new URLSearchParams({ playlist: key })}`;
}

export async function downloadMusic(ideaId: number, key: string, format: MusicFormat) {
  const res = await fetch(`${API_BASE}/ideas/${ideaId}/music`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key, format }),
  });
  return handleResponse<{ status: string }>(res);
}

export async function removeMusicDownload(ideaId: number, key: string) {
  const res = await fetch(`${API_BASE}/ideas/${ideaId}/music`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key }),
  });
  return handleResponse<{ urls: string[]; media_type: import("./types").Idea["media_type"]; has_media: boolean }>(res);
}

// --- Stickers ---

export async function fetchStickerTray() {
  const res = await fetch(`${API_BASE}/stickers`);
  return handleResponse<{ stickers: import("./stickers").Sticker[] }>(res);
}

export async function addSticker(picture: Blob) {
  const form = new FormData();
  form.append("file", picture, "sticker");
  const res = await fetch(`${API_BASE}/stickers`, { method: "POST", body: form });
  return handleResponse<import("./stickers").Sticker>(res);
}

export async function removeSticker(id: number) {
  const res = await fetch(`${API_BASE}/stickers/${id}`, { method: "DELETE" });
  return handleResponse<{ message: string }>(res);
}

export async function fetchNoteStickers(ideaId: number) {
  const res = await fetch(`${API_BASE}/ideas/${ideaId}/stickers`);
  return handleResponse<{ stickers: Omit<import("./stickers").Placed, "key">[] }>(res);
}

export async function saveNoteStickers(ideaId: number, stickers: import("./stickers").Position[]) {
  const res = await fetch(`${API_BASE}/ideas/${ideaId}/stickers`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ stickers }),
    keepalive: true, // a move made just before leaving the page still arrives
  });
  return handleResponse<{ message: string }>(res);
}

// --- Public links (public_links.py) ---
export type PublicLink = { token: string; path: string; created_at: string; views: number; include_thread: boolean };
export type PublicLinkState = { allowed: boolean; has_thread: boolean; link: PublicLink | null };

export async function fetchPublicLink(ideaId: number) {
  const res = await fetch(`${API_BASE}/ideas/${ideaId}/public-link`);
  return handleResponse<PublicLinkState>(res);
}

/** Creates the note's link (or returns the existing one); include_thread changes it. */
export async function createPublicLink(ideaId: number, includeThread?: boolean) {
  const res = await fetch(`${API_BASE}/ideas/${ideaId}/public-link`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(includeThread === undefined ? {} : { include_thread: includeThread }),
  });
  return handleResponse<PublicLinkState>(res);
}

export async function revokePublicLink(ideaId: number) {
  const res = await fetch(`${API_BASE}/ideas/${ideaId}/public-link`, { method: "DELETE" });
  return handleResponse<PublicLinkState>(res);
}

/** Set an audio attachment's album cover (the note's owner only). */
export async function setMediaCover(mediaId: number, image: File) {
  const formData = new FormData();
  formData.append("image", image);
  const res = await fetch(`${API_BASE}/media/${mediaId}/cover`, { method: "PUT", body: formData });
  return handleResponse<{ cover?: string; cover_palette?: string[] | null }>(res);
}

/** Remove a picked album cover; a downloaded song gets its own one back. */
export async function removeMediaCover(mediaId: number) {
  const res = await fetch(`${API_BASE}/media/${mediaId}/cover`, { method: "DELETE" });
  return handleResponse<{ cover?: string; cover_palette?: string[] | null }>(res);
}
