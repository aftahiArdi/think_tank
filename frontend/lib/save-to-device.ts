"use client";

// Save an attachment to the phone. On iPhone the share sheet is the only way to
// reach "Save Image" / "Save Video" (Photos) and "Save to Files", so files are
// handed to navigator.share. Elsewhere it falls back to a normal download.
//
// iOS only opens the share sheet straight from a tap. Fetching the file first
// can use up that window on a slow connection, so a fetched file is kept and a
// second tap shares it instantly (callers show "Tap again to save").

import { displayName } from "@/lib/media";

export interface SaveItem {
  url: string;
  filename: string;
}

const fetched = new Map<string, File>();

async function load(item: SaveItem): Promise<File> {
  const hit = fetched.get(item.url);
  if (hit) return hit;
  const res = await fetch(item.url);
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const blob = await res.blob();
  const file = new File([blob], displayName(item.filename), { type: blob.type || "application/octet-stream" });
  fetched.set(item.url, file);
  return file;
}

function download(file: File) {
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

const canShareFiles = (files: File[]) =>
  typeof navigator !== "undefined" && !!navigator.canShare && navigator.canShare({ files });

/** "saved", "cancelled", or "retry" (the file is ready now; ask for one more tap). */
export async function saveToDevice(items: SaveItem[]): Promise<"saved" | "cancelled" | "retry"> {
  const files = await Promise.all(items.map(load));
  // Phones: the share sheet. Desktops can share too, but a download is what
  // people expect there.
  const touch = typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;
  if (touch && canShareFiles(files)) {
    try {
      await navigator.share({ files });
      return "saved";
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return "cancelled";
      if (e instanceof DOMException && e.name === "NotAllowedError") return "retry";
      throw e;
    }
  }
  files.forEach(download);
  return "saved";
}

export function isReady(items: SaveItem[]) {
  return items.every((i) => fetched.has(i.url));
}
