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
) {
  const body: Record<string, unknown> = { content, category_id: categoryId };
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

export async function searchIdeasText(query: string, limit = 50, tagId?: number | null) {
  const params = new URLSearchParams({ q: query, limit: String(limit) });
  if (tagId != null) params.set("tag_id", String(tagId));
  const res = await fetch(`${API_BASE}/ideas/search?${params.toString()}`);
  return handleResponse<{ ideas: import("./types").Idea[]; total: number }>(res);
}

export async function searchIdeas(
  query: string,
  excludeIds: number[] = [],
  limit = 10,
  tagId?: number | null,
) {
  const res = await fetch(`${API_BASE}/search`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, exclude_ids: excludeIds, limit, tag_id: tagId ?? null }),
  });
  return handleResponse<{ results: import("./types").SearchResult[] }>(res);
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

export interface DailySummary {
  date: string;
  summary: string | null;
  idea_count?: number;
  created_at?: string;
  cached?: boolean;
  pending?: boolean;
  error?: string;
}

export async function fetchDailySummary(date?: string) {
  const params = new URLSearchParams();
  if (date) params.set("date", date);
  const res = await fetch(`${API_BASE}/summary/daily${params.toString() ? `?${params}` : ""}`);
  return handleResponse<DailySummary>(res);
}

export interface DailySummaryEntry {
  date: string;
  summary: string;
  idea_count: number;
  created_at: string;
}

export async function fetchIdeasByDate(date: string) {
  const res = await fetch(`${API_BASE}/ideas/by-date?date=${encodeURIComponent(date)}`);
  return handleResponse<{ ideas: import("./types").Idea[] }>(res);
}

export async function fetchAllDailySummaries() {
  const res = await fetch(`${API_BASE}/summary/daily/all`);
  return handleResponse<{ summaries: DailySummaryEntry[] }>(res);
}

export async function generateDailySummary(force = false, date?: string) {
  const res = await fetch(`${API_BASE}/summary/daily`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ force, date }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Request failed: ${res.status}`);
  }
  const initial = (await res.json()) as DailySummary;
  if (initial.summary) return initial;

  // Backend returned 202 pending — poll GET /summary/daily until the row
  // lands or an error is reported. Ollama on CPU can take 1-2 min.
  const pollDate = initial.date || date;
  const deadline = Date.now() + 10 * 60 * 1000; // 10 min ceiling
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 4000));
    const current = await fetchDailySummary(pollDate);
    if (current.error) throw new Error(current.error);
    // A stored summary is not proof the job finished: during a regenerate the
    // previous one is still there. Only the server's job state says "done".
    if (current.pending) continue;
    if (current.summary) return current;
    // Not pending, no error, nothing stored: the job was lost (API restarted).
    throw new Error("Summary generation was interrupted — try again.");
  }
  throw new Error("Summary is still generating — check back shortly.");
}

export async function transcribeAudio(ideaId: number) {
  const res = await fetch(`${API_BASE}/transcribe`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idea_id: ideaId }),
  });
  return handleResponse<{ id: number; content: string; transcription: string }>(res);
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

export async function shareIdea(ideaId: number) {
  const res = await fetch(`${API_BASE}/feed/share/${ideaId}`, { method: "POST" });
  return handleResponse<{ id: number }>(res);
}

export async function unshareIdea(ideaId: number) {
  const res = await fetch(`${API_BASE}/feed/share/${ideaId}`, { method: "DELETE" });
  return handleResponse<{ message: string }>(res);
}

export async function fetchProfile() {
  const res = await fetch(`${API_BASE}/profile`);
  return handleResponse<{ username: string; avatar_url: string | null }>(res);
}

export async function uploadAvatar(file: File) {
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
