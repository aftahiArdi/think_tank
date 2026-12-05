// Offline capture outbox: persistence + network around the pure state machine
// in lib/machines/outbox.ts (which is what `npm run verify` model-checks).
//
// Every text capture goes through here. It is written to localStorage BEFORE
// any network call, so a thought survives no signal, a dropped request, a
// closed app or a dead battery, and is sent when the server is reachable again.
// Each capture carries a client_id the server stores at most once, so retrying
// is always safe.

import { getCurrentUsername } from "@/lib/biometric";
import { outboxNext, outboxNextToSend, type OutboxEntry, type OutboxEvent } from "@/lib/machines/outbox";
import type { Tag } from "@/lib/types";

export interface CapturePayload {
  content: string;
  categoryId?: number;
  location: { latitude: number; longitude: number } | null;
  tags: Tag[];
  /** Vancouver "YYYY-MM-DD HH:MM:SS" at the moment of capture. */
  capturedAt: string;
  /** Reply to an older note ("reply to past you"). */
  parentId?: number;
  /** A reply written in an idea's thread: kept inside that idea, not the feed. */
  thread?: boolean;
  /** The reflection prompt this capture answers. */
  prompt?: string;
}
export type CaptureEntry = OutboxEntry<CapturePayload>;

type SyncedListener = (entry: CaptureEntry, ideaId: number) => void;

const RETRY_MS = 20_000;
const KEY_PREFIX = "tt-outbox:";
const ANON_KEY = `${KEY_PREFIX}anon`;
const storageKey = () => `${KEY_PREFIX}${getCurrentUsername() ?? "anon"}`;
const EMPTY: readonly CaptureEntry[] = [];

let entries: readonly CaptureEntry[] = EMPTY;
let loadedKey: string | null = null;
let flushing = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
// Captures that exist only in this tab's memory because the phone refused the
// write (storage full or disabled). They are still sent, and the UI says so.
const unpersisted = new Set<string>();
let persistFailed = false;
const listeners = new Set<() => void>();
const syncedListeners = new Set<SyncedListener>();

/** Read a stored outbox. Unreadable data is moved aside, never overwritten:
 *  it may still hold notes that can be recovered by hand. */
function readStored(key: string): CaptureEntry[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error("not a list");
    return parsed as CaptureEntry[];
  } catch {
    try {
      if (raw) {
        localStorage.setItem(`tt-outbox-corrupt:${Date.now()}`, raw);
        localStorage.removeItem(key);
      }
    } catch {
      /* nothing more we can do */
    }
    return [];
  }
}

/** Write the outbox. If the phone is out of space, give up the feed snapshot
 *  (a cache the server can rebuild) to make room for notes (which it can't). */
function writeStored(key: string, list: readonly CaptureEntry[]): boolean {
  const data = JSON.stringify(list);
  try {
    localStorage.setItem(key, data);
    return true;
  } catch {
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && k.startsWith("tt-feed-cache:")) localStorage.removeItem(k);
      }
      localStorage.setItem(key, data);
      return true;
    } catch {
      return false;
    }
  }
}

/** Storage is the source of truth, because another tab (Safari next to the
 *  installed app) may have captured something this tab has never seen. Writing
 *  back this tab's older copy would erase it. In-flight status is per-tab
 *  knowledge, so entries this tab already holds keep their in-memory version. */
function mergedWithStorage(key: string): readonly CaptureEntry[] {
  const mine = new Map(entries.map((e) => [e.clientId, e]));
  const stored = readStored(key);
  const storedIds = new Set(stored.map((e) => e.clientId));
  return [
    // "sending" written by another tab says nothing about this one, and that tab
    // may be gone. Treat it as queued: a double send is harmless (the server
    // stores a client_id once), a note stuck behind a dead tab is not.
    ...stored.map(
      (e) => mine.get(e.clientId) ?? (e.status === "sending" ? { ...e, status: "queued" as const } : e),
    ),
    ...entries.filter((e) => unpersisted.has(e.clientId) && !storedIds.has(e.clientId)),
  ];
}

const same = (a: readonly CaptureEntry[], b: readonly CaptureEntry[]) =>
  JSON.stringify(a) === JSON.stringify(b);

function setEntries(next: readonly CaptureEntry[]) {
  if (same(next, entries)) return;
  entries = next;
  listeners.forEach((l) => l());
}

function load() {
  if (typeof window === "undefined") return;
  const key = storageKey();
  if (key === loadedKey) return; // also re-loads after signing in as someone else
  loadedKey = key;
  unpersisted.clear();
  let stored = readStored(key);
  if (key !== ANON_KEY) {
    // Captures made while the sign-in cookie had lapsed (the offline shell still
    // opens) were filed under "anon". Adopt them now that we know whose they are.
    const anon = readStored(ANON_KEY);
    if (anon.length) {
      const have = new Set(stored.map((e) => e.clientId));
      stored = [...stored, ...anon.filter((e) => !have.has(e.clientId))];
      if (writeStored(key, stored)) localStorage.removeItem(ANON_KEY);
    }
  }
  // Anything "sending" when the app last closed has nobody waiting on it.
  entries = outboxNext(stored, { type: "RESTORED" });
  // Ask the browser not to evict this site's storage under pressure.
  void navigator.storage?.persist?.().catch(() => {});
}

function dispatch(event: OutboxEvent<CapturePayload>) {
  load();
  const key = loadedKey ?? storageKey();
  const next = outboxNext(mergedWithStorage(key), event);
  if (writeStored(key, next)) {
    unpersisted.clear();
    persistFailed = false;
  } else {
    next.forEach((e) => unpersisted.add(e.clientId));
    persistFailed = true;
  }
  const changed = !same(next, entries);
  entries = next;
  if (changed || persistFailed) listeners.forEach((l) => l());
}

/** True when a capture could not be written to the phone's storage. It is still
 *  held in memory and will be sent, but would not survive the app closing. */
export const outboxPersistFailed = () => persistFailed;

export function subscribeOutbox(listener: () => void): () => void {
  load();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function getOutbox(): readonly CaptureEntry[] {
  load();
  return entries;
}
export const getServerOutbox = (): readonly CaptureEntry[] => EMPTY;

/** Called with the server's id the moment a capture is confirmed stored. */
export function onCaptureSynced(listener: SyncedListener): () => void {
  syncedListeners.add(listener);
  return () => {
    syncedListeners.delete(listener);
  };
}

export function enqueueCapture(payload: CapturePayload): string {
  load();
  const clientId =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  dispatch({ type: "ENQUEUE", clientId, payload });
  void flushOutbox();
  return clientId;
}

export function discardCapture(clientId: string) {
  dispatch({ type: "DISCARD", clientId });
}

type SendResult =
  | { kind: "ok"; id: number }
  | { kind: "retry"; unreachable: boolean }
  | { kind: "rejected"; error: string };

async function send(entry: CaptureEntry): Promise<SendResult> {
  const p = entry.payload;
  const body: Record<string, unknown> = {
    content: p.content,
    category_id: p.categoryId,
    client_id: entry.clientId,
    captured_at: p.capturedAt,
  };
  if (p.location) {
    body.latitude = p.location.latitude;
    body.longitude = p.location.longitude;
  }
  if (p.tags.length > 0) body.tag_ids = p.tags.map((t) => t.id);
  if (p.parentId) body.parent_id = p.parentId;
  if (p.thread) body.thread = true;
  if (p.prompt) body.prompt = p.prompt;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch("/api/flask/ideas", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (res.ok) {
      const data = (await res.json()) as { id: number };
      return { kind: "ok", id: data.id };
    }
    // 400/413/422: the server will never accept this body, so retrying is
    // pointless. Everything else (signed out, proxy/server trouble) is temporary.
    if ([400, 413, 422].includes(res.status)) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      return { kind: "rejected", error: data.error || `Rejected (${res.status})` };
    }
    return { kind: "retry", unreachable: false };
  } catch {
    return { kind: "retry", unreachable: true }; // offline, DNS, timeout
  } finally {
    clearTimeout(timeout);
  }
}

function scheduleRetry() {
  if (retryTimer || typeof window === "undefined") return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void flushOutbox();
  }, RETRY_MS);
}

/** Send everything that is queued, oldest first. Safe to call at any time. */
export async function flushOutbox(): Promise<void> {
  load();
  if (flushing) return;
  flushing = true;
  // Captures the server answered with an error this round. They stay queued and
  // are retried later, but must not hold back the ones behind them: each note
  // carries its own capture time, so arrival order doesn't matter.
  const deferred = new Set<string>();
  try {
    for (;;) {
      const entry = outboxNextToSend(entries.filter((e) => !deferred.has(e.clientId)));
      if (!entry) break;
      dispatch({ type: "SEND_START", clientId: entry.clientId });
      const result = await send(entry);
      if (result.kind === "ok") {
        // Listeners first, in the same tick as the removal, so the feed swaps
        // the pending row for the saved one without a gap.
        syncedListeners.forEach((l) => l(entry, result.id));
        dispatch({ type: "SEND_OK", clientId: entry.clientId });
      } else if (result.kind === "rejected") {
        dispatch({ type: "SEND_REJECTED", clientId: entry.clientId, error: result.error });
      } else {
        dispatch({ type: "SEND_RETRY", clientId: entry.clientId });
        if (result.unreachable) break; // no server at all: nothing else will get through either
        deferred.add(entry.clientId);
      }
    }
  } finally {
    flushing = false;
    if (entries.some((e) => e.status === "queued")) scheduleRetry();
  }
}

let started = false;
/** Wire up the triggers that drain the outbox. Idempotent; call once on app start. */
export function startOutboxSync() {
  if (started || typeof window === "undefined") return;
  started = true;
  load();
  window.addEventListener("online", () => void flushOutbox());
  // Another tab changed the outbox: pick up its captures immediately.
  window.addEventListener("storage", (e) => {
    if (e.key && e.key === loadedKey) setEntries(mergedWithStorage(e.key));
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void flushOutbox();
  });
  void flushOutbox();
}
