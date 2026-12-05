"use client";

import { useRef, useState } from "react";
import useSWR from "swr";
import { ClipboardPaste, ImagePlus, Smile, X } from "lucide-react";
import { toast } from "sonner";
import { addSticker, fetchStickerTray, removeSticker } from "@/lib/api";
import { haptics } from "@/lib/haptics";
import type { Sticker } from "@/lib/stickers";

const NOTHING = "Nothing to paste. Copy a sticker or a cut-out first.";

/** Shrink before sending, keeping transparency. If this browser can't read the
 *  picture, send it as it is and let the server try. */
async function shrink(picture: Blob): Promise<Blob> {
  try {
    const image = await createImageBitmap(picture);
    const scale = Math.min(1, 1024 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
    image.close();
    const out = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
    return out ?? picture;
  } catch {
    return picture;
  }
}

/** Pictures held inside the page already. Web addresses are never fetched. */
async function inlinePictures(images: Iterable<HTMLImageElement>): Promise<Blob[]> {
  const local = [...images].map((i) => i.getAttribute("src") ?? "").filter((s) => /^(blob:|data:image\/)/.test(s));
  const got = await Promise.all(local.map((s) => fetch(s).then((r) => r.blob()).catch(() => null)));
  return got.filter((b): b is Blob => !!b);
}

const tile = "flex-shrink-0 w-16 h-16 rounded-xl flex flex-col items-center justify-center gap-1 text-[10px] font-medium";
const tileStyle = { backgroundColor: "var(--background)", border: "1px solid var(--border)", color: "var(--muted-foreground)" };

export function StickerTray({ onPick, onDone }: { onPick: (s: Sticker) => void; onDone: () => void }) {
  const { data, error, mutate } = useSWR("sticker-tray", fetchStickerTray);
  const [busy, setBusy] = useState(false);
  const [tidying, setTidying] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const mine = data?.stickers ?? [];

  const bringIn = async (pictures: Blob[]) => {
    if (!pictures.length) return;
    setBusy(true);
    try {
      for (const picture of pictures) {
        const made = await addSticker(await shrink(picture));
        await mutate((d) => ({ stickers: [made, ...(d?.stickers ?? [])] }), { revalidate: false });
        // One at a time goes straight onto the note.
        if (pictures.length === 1) onPick(made);
      }
      haptics.success();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't add that sticker.");
    } finally {
      setBusy(false);
    }
  };

  const paste = async () => {
    try {
      const found: Blob[] = [];
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => t.startsWith("image/"));
        if (type) found.push(await item.getType(type));
      }
      if (!found.length) toast(NOTHING);
      await bringIn(found);
    } catch {
      toast(NOTHING);
    }
  };

  // The keyboard box: the iPhone's emoji keyboard (or a long-press Paste) puts a
  // sticker in it, which we take out again.
  const onBoxPaste = async (e: React.ClipboardEvent) => {
    e.preventDefault();
    let found: Blob[] = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
    if (!found.length) {
      const html = new DOMParser().parseFromString(e.clipboardData.getData("text/html"), "text/html");
      found = await inlinePictures(html.images);
    }
    if (!found.length) toast(NOTHING);
    await bringIn(found);
  };
  const onBoxInput = async (e: React.FormEvent<HTMLDivElement>) => {
    const box = e.currentTarget;
    const found = await inlinePictures(box.querySelectorAll("img"));
    box.textContent = "";
    if (found.length) await bringIn(found);
    else toast("Only stickers and pictures work here, not plain emoji.");
  };

  const forget = async (id: number) => {
    try {
      await removeSticker(id);
      await mutate((d) => ({ stickers: (d?.stickers ?? []).filter((s) => s.id !== id) }), { revalidate: false });
    } catch {
      toast.error("Couldn't remove it.");
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between px-4">
        <span className="text-xs font-semibold" style={{ color: "var(--foreground)" }}>
          {busy ? "Adding…" : "Stickers"}
        </span>
        <div className="flex items-center gap-4">
          {mine.length > 0 && (
            <button type="button" onClick={() => setTidying((v) => !v)} className="tap text-xs font-medium"
              style={{ color: "var(--muted-foreground)" }}>
              {tidying ? "Finished" : "Edit"}
            </button>
          )}
          <button type="button" onClick={onDone} className="tap text-xs font-semibold" style={{ color: "var(--primary)" }}>
            Done
          </button>
        </div>
      </div>

      <div className="flex gap-2 overflow-x-auto px-4 pb-1">
        <button type="button" className={tile} style={tileStyle} disabled={busy} onClick={() => input.current?.click()}>
          <ImagePlus size={18} /> Photo
        </button>
        <input ref={input} type="file" accept="image/*" multiple hidden
          onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ""; void bringIn(files); }} />
        <button type="button" className={tile} style={tileStyle} disabled={busy} onClick={paste}>
          <ClipboardPaste size={18} /> Paste
        </button>
        <label className={`${tile} relative`} style={tileStyle}>
          <Smile size={18} /> Keyboard
          <div contentEditable suppressContentEditableWarning role="textbox" aria-label="Add from the sticker keyboard"
            onPaste={onBoxPaste} onInput={onBoxInput}
            className="absolute inset-0 overflow-hidden rounded-xl opacity-0 focus:opacity-100 focus:bg-[var(--card)] focus:ring-2 focus:ring-[var(--primary)] text-base" />
        </label>

        {mine.map((s) => (
          <div key={s.id} className="relative flex-shrink-0">
            <button type="button" aria-label={tidying ? "Remove from tray" : "Add to note"} className={tile}
              style={tileStyle} onClick={() => (tidying ? forget(s.id) : onPick(s))}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={s.url} alt="" loading="lazy" className="w-14 h-14 object-contain" />
            </button>
            {tidying && (
              <span className="pointer-events-none absolute top-0 right-0 rounded-full p-0.5"
                style={{ backgroundColor: "var(--destructive)", color: "#fff" }}><X size={11} /></span>
            )}
          </div>
        ))}
      </div>

      <p className="px-4 text-[10px]" style={{ color: "var(--muted-foreground)" }}>
        {error ? "Couldn't load your stickers."
          : tidying ? "Tap a sticker to take it out of your tray. Notes keep theirs."
          : mine.length ? "Tap to add. Drag to move, pinch to resize, drop below to remove."
          : "Add a photo, paste a cut-out, or tap Keyboard and pick a sticker."}
      </p>
    </div>
  );
}
