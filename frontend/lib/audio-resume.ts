"use client";

import { getCurrentUsername } from "@/lib/biometric";

const CHECKPOINT_MS = 1000;

/** Remember this file's playhead for the signed-in account on this device. */
export function bindAudioResume(audio: HTMLAudioElement, src: string): () => void {
  let username: string | null;
  let position = 0;
  const url = new URL(src, window.location.href);
  const keyFor = (user: string) => `tt-audio-position:${encodeURIComponent(user)}:${url.origin}${url.pathname}`;
  let olderKey: string | undefined;
  try {
    username = getCurrentUsername();
    if (!username || !["http:", "https:"].includes(url.protocol)) return () => {};
    const key = keyFor(username);
    if (/\.(?:yt-[A-Za-z0-9_-]{11}|sp-[A-Za-z0-9]{22})\.mp3$/.test(url.pathname)) {
      olderKey = key.slice(0, -4) + ".m4a";
    }
    const stored = Number(localStorage.getItem(key) ?? (olderKey ? localStorage.getItem(olderKey) : null));
    if (Number.isFinite(stored) && stored > 0) position = stored;
  } catch {
    return () => {};
  }

  const key = keyFor(username);
  let waiting = position > 0;
  let saved = position;
  let lastWrite = 0;

  function save() {
    if (waiting || audio.currentSrc !== url.href || audio.readyState < 1) return;
    const time = audio.ended ? 0 : audio.currentTime;
    if (!Number.isFinite(time) || time < 0 || time === saved) return;
    try {
      if (getCurrentUsername() !== username) return;
      if (time > 0) localStorage.setItem(key, String(time));
      else {
        localStorage.removeItem(key);
        if (olderKey) localStorage.removeItem(olderKey);
      }
      saved = time;
      lastWrite = performance.now();
    } catch { /* Playback still works if browser storage is unavailable. */ }
  }

  function restore() {
    if (!waiting || audio.currentSrc !== url.href || audio.readyState < 1) return;
    try {
      // An audio file may have changed length since the last listen.
      audio.currentTime = Number.isFinite(audio.duration) && position >= audio.duration ? 0 : position;
      waiting = false;
    } catch { /* Another metadata event can make seeking possible. */ }
  }

  function checkpoint() {
    if (performance.now() - lastWrite >= CHECKPOINT_MS) save();
  }

  function onVisibilityChange() {
    if (document.visibilityState === "hidden") save();
  }

  audio.addEventListener("loadedmetadata", restore);
  audio.addEventListener("canplay", restore);
  audio.addEventListener("timeupdate", checkpoint);
  audio.addEventListener("seeked", save);
  audio.addEventListener("pause", save);
  audio.addEventListener("ended", save);
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pagehide", save);
  restore();

  return () => {
    save();
    audio.removeEventListener("loadedmetadata", restore);
    audio.removeEventListener("canplay", restore);
    audio.removeEventListener("timeupdate", checkpoint);
    audio.removeEventListener("seeked", save);
    audio.removeEventListener("pause", save);
    audio.removeEventListener("ended", save);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("pagehide", save);
  };
}
