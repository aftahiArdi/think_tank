"use client";

// The app's one music player. A single <audio> element lives outside React for
// the whole session, so a song keeps playing while you move between screens,
// and iOS keeps it going with the screen locked (lock screen controls come from
// the Media Session API below).
//
// React reads coarse state (which track, playing or not) through
// useSyncExternalStore. The playhead is NOT in that state: components that draw
// progress read audio.currentTime in their own requestAnimationFrame loop, so
// playback never re-renders the tree 60 times a second.

import { useSyncExternalStore } from "react";
import { extendedQueue, skipTarget } from "@/lib/media";
import { bindAudioResume } from "@/lib/audio-resume";

export interface Track {
  /** Unique per attachment: the upload URL. */
  src: string;
  title: string;
  artist: string | null;
  artwork: string | null;
  /** Main colours of the cover (hex), worked out by the server. */
  palette?: string[] | null;
  ideaId: number;
}

export interface PlayerState {
  track: Track | null;
  queue: Track[];
  index: number;
  playing: boolean;
  /** Waiting on the network (start of a song, or after a seek). */
  buffering: boolean;
  duration: number;
  error: boolean;
}

const INITIAL: PlayerState = {
  track: null, queue: [], index: 0, playing: false, buffering: false, duration: 0, error: false,
};

// Kept on the page (globalThis), not just in this module. Right after a
// deploy an open app can briefly run old and new code side by side, which
// loads this module twice; with module-level state each copy had its own
// player, so a song started by one copy played while the bar (the other copy)
// showed nothing. One shared hub means every copy sees the same player.
interface Hub {
  state: PlayerState;
  audio: HTMLAudioElement | null;
  listeners: Set<() => void>;
  bufferTimer: ReturnType<typeof setTimeout> | null;
  releasePosition?: () => void;
}
const hub: Hub = (() => {
  if (typeof window === "undefined") {
    return { state: INITIAL, audio: null, listeners: new Set(), bufferTimer: null };
  }
  const g = globalThis as unknown as { __ttPlayer?: Hub };
  g.__ttPlayer ??= { state: INITIAL, audio: null, listeners: new Set(), bufferTimer: null };
  return g.__ttPlayer;
})();

function set(patch: Partial<PlayerState>) {
  hub.state = { ...hub.state, ...patch };
  hub.listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  hub.listeners.add(l);
  return () => { hub.listeners.delete(l); };
}

export function usePlayer(): PlayerState {
  return useSyncExternalStore(subscribe, () => hub.state, () => INITIAL);
}

/** The live element, for progress drawing. null until something has played. */
export function playerAudio(): HTMLAudioElement | null {
  return hub.audio;
}

// A spinner only for a real wait: most starts and seeks land within a few
// hundred milliseconds, and flashing one each time looks jittery.
function startBuffering() {
  if (hub.bufferTimer || hub.state.buffering) return;
  hub.bufferTimer = setTimeout(() => { hub.bufferTimer = null; set({ buffering: true }); }, 350);
}
function stopBuffering() {
  if (hub.bufferTimer) { clearTimeout(hub.bufferTimer); hub.bufferTimer = null; }
  if (hub.state.buffering) set({ buffering: false });
}

function element(): HTMLAudioElement {
  if (hub.audio) return hub.audio;
  const a = new Audio();
  a.preload = "auto";
  a.setAttribute("playsinline", "");
  a.addEventListener("play", () => set({ playing: true, error: false }));
  a.addEventListener("pause", () => set({ playing: false }));
  a.addEventListener("waiting", startBuffering);
  a.addEventListener("playing", stopBuffering);
  a.addEventListener("canplay", stopBuffering);
  a.addEventListener("durationchange", () => {
    set({ duration: Number.isFinite(a.duration) ? a.duration : 0 });
    syncPosition();
  });
  a.addEventListener("ratechange", syncPosition);
  a.addEventListener("seeked", syncPosition);
  a.addEventListener("ended", () => {
    if (!skip("next")) set({ playing: false });
  });
  a.addEventListener("error", () => { stopBuffering(); set({ playing: false, error: true }); });
  hub.audio = a;
  bindMediaSession();
  window.addEventListener("pagehide", persistSession);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") persistSession();
  });
  return a;
}

// --- Media Session: lock screen, Control Centre, headphones, CarPlay ---

function bindMediaSession() {
  if (!("mediaSession" in navigator)) return;
  const ms = navigator.mediaSession;
  const on = (action: MediaSessionAction, fn: MediaSessionActionHandler | null) => {
    try { ms.setActionHandler(action, fn); } catch { /* unsupported action */ }
  };
  on("play", () => void resume());
  on("pause", () => pause());
  on("seekbackward", (d) => seekBy(-(d.seekOffset ?? 15)));
  on("seekforward", (d) => seekBy(d.seekOffset ?? 15));
  on("seekto", (d) => { if (d.seekTime != null) seek(d.seekTime); });
  on("previoustrack", () => { skip("prev"); });
  on("nexttrack", () => { skip("next"); });
}

function syncMetadata() {
  if (!("mediaSession" in navigator) || !hub.state.track) return;
  const t = hub.state.track;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: t.title,
    artist: t.artist ?? "",
    album: "Think Tank",
    artwork: t.artwork
      ? [{ src: t.artwork, sizes: "512x512" }]
      : [{ src: "/icon-512.png", sizes: "512x512", type: "image/png" }],
  });
}

function syncPosition() {
  if (!hub.audio || !("mediaSession" in navigator) || !navigator.mediaSession.setPositionState) return;
  const duration = hub.audio.duration;
  if (!Number.isFinite(duration) || duration <= 0) return;
  try {
    navigator.mediaSession.setPositionState({
      duration,
      playbackRate: hub.audio.playbackRate || 1,
      position: Math.min(hub.audio.currentTime, duration),
    });
  } catch { /* position briefly past duration while seeking */ }
}

// --- controls ---

/** Play `track`, with `queue` (other songs of the same note) for next/previous.
 *  Must run inside the tap handler: iOS only starts hub.audio from a user gesture,
 *  so the element is created and play() called before anything is awaited. */
export function play(track: Track, queue: Track[] = [track]) {
  const a = element();
  if (hub.state.track?.src === track.src && !hub.state.error) {
    if (a.paused) void resume();
    return;
  }
  const list = queue.some((t) => t.src === track.src) ? queue : [track];
  load(list, list.findIndex((t) => t.src === track.src));
}

function load(queue: Track[], index: number) {
  const a = element();
  const track = queue[index];
  hub.releasePosition?.();
  set({ track, queue, index, duration: 0, error: false });
  startBuffering();
  a.src = track.src;
  hub.releasePosition = bindAudioResume(a, track.src);
  syncMetadata();
  a.play().catch(() => { stopBuffering(); set({ playing: false }); });
  persistSession();
}

// --- surviving a full page load ---
// The song, its queue and whether it was playing are kept for this tab in
// sessionStorage; the playhead itself is kept by audio-resume. After a reload
// the bar comes back with the same song at the same spot. Browsers only allow
// sound without a fresh tap on sites you use a lot, so if play() is refused
// the song waits, paused, one tap from carrying on.
const SESSION_KEY = "tt-now-playing";
const SESSION_MAX_AGE = 30 * 60_000;

function persistSession() {
  try {
    if (!hub.state.track || !hub.audio) { sessionStorage.removeItem(SESSION_KEY); return; }
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({
      queue: hub.state.queue, index: hub.state.index,
      playing: !hub.audio.paused || hub.state.buffering, at: Date.now(),
    }));
  } catch { /* storage unavailable: nothing to restore later */ }
}

export function restoreSession() {
  if (typeof window === "undefined" || hub.state.track) return;
  let saved: { queue: Track[]; index: number; playing: boolean; at: number } | null = null;
  try {
    saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? "null");
  } catch { return; }
  if (!saved || !Array.isArray(saved.queue) || !saved.queue[saved.index]?.src
      || Date.now() - saved.at > SESSION_MAX_AGE) return;
  const a = element();
  const track = saved.queue[saved.index];
  set({ track, queue: saved.queue, index: saved.index, duration: 0, error: false, playing: false });
  a.src = track.src;
  hub.releasePosition = bindAudioResume(a, track.src);
  syncMetadata();
  // Only desktop browsers may start sound without a tap; iPhones wait for one.
  if (saved.playing && !/iPhone|iPad|iPod/.test(navigator.userAgent)) a.play().catch(() => set({ playing: false }));
}

export async function resume() {
  const a = element();
  // A song that failed to load (network drop, app reopened) is loaded again.
  if (hub.state.error && hub.state.track) { load(hub.state.queue, hub.state.index); return; }
  try {
    await a.play();
  } catch {
    set({ playing: false });
  }
}

export function pause() {
  hub.audio?.pause();
}

export function toggle() {
  if (!hub.audio || hub.audio.paused) void resume();
  else pause();
}

export function seek(seconds: number) {
  if (!hub.audio) return;
  const max = Number.isFinite(hub.audio.duration) ? hub.audio.duration : seconds;
  hub.audio.currentTime = Math.max(0, Math.min(seconds, max));
}

export function seekBy(delta: number) {
  if (hub.audio) seek(hub.audio.currentTime + delta);
}

/** Returns false when there was nowhere to go. */
export function skip(dir: "next" | "prev"): boolean {
  if (!hub.audio || !hub.state.track) return false;
  const to = skipTarget(dir, hub.state.index, hub.state.queue.length, hub.audio.currentTime);
  if (!to) return false;
  if (to.index === hub.state.index) {
    seek(0);
    if (hub.audio.paused) void resume();
  } else {
    load(hub.state.queue, to.index);
  }
  return true;
}

/** More of the list being played has loaded: let it play on into the new songs. */
export function extendQueue(next: Track[]) {
  const queue = extendedQueue(hub.state.queue, next);
  if (queue) set({ queue });
}

export function removeFromQueue(urls: string[]) {
  const track = hub.state.track;
  if (!track) return;
  if (urls.includes(track.src)) {
    close();
    return;
  }
  const queue = hub.state.queue.filter((entry) => !urls.includes(entry.src));
  set({ queue, index: queue.findIndex((entry) => entry.src === track.src) });
}

/** Stop and hide the player. */
export function close() {
  if (hub.audio) {
    hub.releasePosition?.();
    hub.releasePosition = undefined;
    hub.audio.pause();
    hub.audio.removeAttribute("src");
    hub.audio.load(); // releases the network connection and buffered hub.audio
  }
  if ("mediaSession" in navigator) navigator.mediaSession.metadata = null;
  set(INITIAL);
  persistSession();
}
