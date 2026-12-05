"use client";

import { displayName } from "@/lib/media";

export interface SaveItem {
  url: string;
  filename: string;
  size?: number;
}

export interface TransferProgress {
  received: number;
  total: number | null;
}

export async function downloadFiles(
  items: SaveItem[],
  onProgress: (progress: TransferProgress) => void,
  signal: AbortSignal,
): Promise<File[]> {
  const transfers = items.map(item => ({ received: 0, total: item.size && item.size > 0 ? item.size : null }));

  function report() {
    let received = 0;
    let total: number | null = 0;
    for (const transfer of transfers) {
      received += transfer.received;
      total = total === null || transfer.total === null ? null : total + transfer.total;
    }
    onProgress({ received, total });
  }

  report();
  return Promise.all(items.map(async (item, index) => {
    const transfer = transfers[index];
    const res = await fetch(item.url, { cache: "no-store", signal });
    if (!res.ok) throw new Error(`Download failed (${res.status})`);
    const length = Number(res.headers.get("Content-Length"));
    if (!res.headers.get("Content-Encoding") && Number.isSafeInteger(length) && length > 0) {
      transfer.total = length;
      report();
    }
    const type = res.headers.get("Content-Type") || "application/octet-stream";
    const reader = res.body?.getReader();
    if (!reader) {
      const blob = await res.blob();
      transfer.received = transfer.total = blob.size;
      report();
      return new File([blob], displayName(item.filename), { type });
    }
    const chunks: BlobPart[] = [];
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        transfer.received += value.byteLength;
        if (transfer.total !== null && transfer.received > transfer.total) transfer.total = null;
        report();
      }
    } finally {
      reader.releaseLock();
    }
    transfer.total = transfer.received;
    report();
    return new File(chunks, displayName(item.filename), { type });
  }));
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

/** iOS may need a second tap to share the downloaded files once they're ready. */
export async function saveToDevice(files: File[]): Promise<"saved" | "cancelled" | "retry"> {
  if (window.matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files })) {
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
