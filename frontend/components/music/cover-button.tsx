"use client";

import { useRef, useState } from "react";
import { mutate as globalMutate } from "swr";
import { toast } from "sonner";
import { ImagePlus, ImageMinus, Images } from "lucide-react";
import { removeMediaCover, setMediaCover } from "@/lib/api";
import { patchFeedIdea } from "@/lib/hooks/use-ideas";
import { haptics } from "@/lib/haptics";
import type { Idea } from "@/lib/types";

/** Everywhere the note's audio shows: the note, its songs, the feed list and Library. */
async function refresh(ideaId: number) {
  const fresh = await globalMutate<Idea>(`idea-${ideaId}`);
  if (fresh) patchFeedIdea(ideaId, { media: fresh.media });
  void globalMutate(`music-${ideaId}`);
  void globalMutate(`feed-idea-${ideaId}`);
  void globalMutate((key) => typeof key === "string" && key.includes("/api/flask/library"));
}

/** Set, change or remove an audio attachment's album cover. The note's owner only. */
export function CoverButton({ mediaId, ideaId, hasCover, onChanged }: {
  mediaId: number; ideaId: number; hasCover: boolean; onChanged?: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(false);

  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setMenu(false);
    try {
      await work();
      await refresh(ideaId);
      onChanged?.();
      haptics.success();
      toast.success(done);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't change the cover");
    } finally {
      setBusy(false);
    }
  };

  const pick = () => { setMenu(false); input.current?.click(); };
  const label = hasCover ? "Change cover" : "Add cover";
  const item = "tap flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium";
  return (
    <span className="relative inline-flex" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
      <input ref={input} type="file" accept="image/*" hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void run(() => setMediaCover(mediaId, file), "Cover set");
        }} />
      <button type="button" aria-label={label} title={label} disabled={busy}
        aria-haspopup={hasCover ? "menu" : undefined} aria-expanded={hasCover ? menu : undefined}
        onClick={() => { haptics.tap(); if (hasCover) setMenu((open) => !open); else pick(); }}
        className="tap grid h-8 w-8 place-items-center rounded-lg disabled:opacity-50"
        style={{ color: "var(--muted-foreground)", backgroundColor: "var(--muted)" }}>
        {hasCover ? <Images size={14} /> : <ImagePlus size={14} />}
      </button>
      {menu && (
        <>
          <span className="fixed inset-0 z-40" aria-hidden="true" onClick={() => setMenu(false)} />
          <span role="menu" className="tt-panel absolute right-0 top-9 z-50 w-40 rounded-xl p-1 shadow-lg"
            style={{ backgroundColor: "var(--popover)", border: "1px solid var(--border)", color: "var(--popover-foreground)" }}>
            <button type="button" role="menuitem" className={item} onClick={pick}>
              <ImagePlus size={14} /> Change cover
            </button>
            <button type="button" role="menuitem" className={item}
              onClick={() => void run(() => removeMediaCover(mediaId), "Cover removed")}>
              <ImageMinus size={14} /> Remove cover
            </button>
          </span>
        </>
      )}
    </span>
  );
}
