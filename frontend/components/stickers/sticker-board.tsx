"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import useSWR from "swr";
import { RotateCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { fetchNoteStickers, saveNoteStickers } from "@/lib/api";
import { haptics } from "@/lib/haptics";
import { MAX_ON_NOTE, clampPlaced, handleDrag, newKey, newPlaced, pinch, toSave, type Placed, type Point, type Sticker } from "@/lib/stickers";
import { StickerTray } from "./sticker-tray";

// Saves go one at a time per note, so an older list never lands after a newer one.
const queues = new Map<number, Promise<unknown>>();

interface Props { ideaId: number; editing?: boolean; onDone?: () => void }

/** The stickers over a note. Place it inside a `relative` block holding the note;
 *  positions are measured from its first `[data-sticker-anchor]`. Outside
 *  editing it never takes a touch, so the note reads and scrolls as ever. */
export function StickerBoard({ ideaId, editing = false, onDone }: Props) {
  const { data, error, mutate } = useSWR(`stickers-${ideaId}`, async () =>
    (await fetchNoteStickers(ideaId)).stickers.map((s) => ({ ...s, key: newKey() })),
    { revalidateOnFocus: false });
  const list = data ?? [];
  const latest = useRef<Placed[]>([]);
  useEffect(() => { latest.current = data ?? []; }, [data]);

  const layer = useRef<HTMLDivElement>(null);
  const tray = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState({ width: 0, height: 0, top: 0 });
  const [selected, setSelected] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [overBin, setOverBin] = useState(false);
  const stop = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    const el = layer.current, note = el?.parentElement;
    if (!el || !note) return;
    const measure = () => {
      const anchor = note.querySelector<HTMLElement>("[data-sticker-anchor]");
      const box = note.getBoundingClientRect();
      const top = anchor ? anchor.getBoundingClientRect().top - box.top : 0;
      setFrame((f) => (f.width === box.width && f.height === box.height && f.top === top
        ? f : { width: box.width, height: box.height, top }));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(note);
    return () => watch.disconnect();
  });

  useEffect(() => () => stop.current?.(), []);
  useEffect(() => { if (!editing) stop.current?.(); }, [editing]);
  useEffect(() => { if (editing && error && !data) toast.error("Couldn't load this note's stickers."); }, [editing, error, data]);

  const show = useCallback((next: Placed[]) => {
    latest.current = next;
    void mutate(next, { revalidate: false });
  }, [mutate]);

  const save = useCallback(() => {
    const body = toSave(latest.current);
    const run = (queues.get(ideaId) ?? Promise.resolve())
      .then(() => saveNoteStickers(ideaId, body))
      .catch(() => { toast.error("Stickers didn't save. Move one to try again."); });
    queues.set(ideaId, run);
  }, [ideaId]);

  const { width, height, top } = frame;
  const maxY = width ? (height - top) / width : 0;

  const add = (s: Sticker) => {
    const el = layer.current;
    // Until the note's stickers have loaded, saving would wipe them.
    if (!el || !data || !width) return;
    if (latest.current.length >= MAX_ON_NOTE) return void toast(`A note holds up to ${MAX_ON_NOTE} stickers.`);
    const room = tray.current?.getBoundingClientRect().top ?? window.innerHeight;
    const middle = (room / 2 - el.getBoundingClientRect().top - top) / width;
    const scatter = () => (Math.random() - 0.5) * 0.2;
    const made = clampPlaced(newPlaced(s, 0.5 + scatter(), middle + scatter()), maxY);
    haptics.tap();
    show([...latest.current, made]);
    setSelected(made.key);
    save();
  };

  /** One finger drags, a second pinches; the corner handle stretches and turns. */
  const grab = (e: React.PointerEvent, key: string, handle: boolean) => {
    if (!editing || stop.current) return;
    e.preventDefault();
    e.stopPropagation();
    const found = latest.current.find((s) => s.key === key);
    const el = layer.current;
    if (!found || !el) return;
    setSelected(key);
    haptics.tap();
    // The one in hand goes on top.
    show([...latest.current.filter((s) => s.key !== key), found]);

    const origin = el.getBoundingClientRect();
    const middle = { x: origin.left + found.x * width, y: origin.top + top + found.y * width };
    const fingers = new Map<number, Point>([[e.pointerId, { x: e.clientX, y: e.clientY }]]);
    let start = found;
    let from: Point[] = [...fingers.values()];
    let moved = false;
    let binned = false;
    const rebase = () => {
      start = latest.current.find((s) => s.key === key) ?? start;
      from = [...fingers.values()];
    };
    const put = (next: Placed) => show(latest.current.map((s) => (s.key === key ? clampPlaced(next, maxY) : s)));

    const down = (ev: PointerEvent) => {
      if (handle || fingers.size >= 2) return;
      ev.preventDefault();
      ev.stopPropagation();
      fingers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      rebase();
    };
    const move = (ev: PointerEvent) => {
      if (!fingers.has(ev.pointerId)) return;
      fingers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      const now = [...fingers.values()];
      if (!moved && Math.hypot(now[0].x - from[0].x, now[0].y - from[0].y) < 3) return;
      moved = true;
      if (handle) return put(handleDrag(start, middle, from[0], now[0]));
      if (now.length === 2) {
        binned = false;
        setDragging(false);
        return put(pinch(start, [from[0], from[1]], [now[0], now[1]], width));
      }
      setDragging(true);
      binned = now[0].y > (tray.current?.getBoundingClientRect().top ?? Infinity);
      setOverBin(binned);
      put({ ...start, x: start.x + (now[0].x - from[0].x) / width, y: start.y + (now[0].y - from[0].y) / width });
    };
    const up = (ev: PointerEvent) => {
      if (!fingers.delete(ev.pointerId)) return;
      if (fingers.size) return rebase();
      if (binned && ev.type === "pointerup") {
        haptics.warning();
        show(latest.current.filter((s) => s.key !== key));
        setSelected(null);
      }
      end();
      save();
    };
    const hold = (ev: TouchEvent) => ev.preventDefault();
    const end = () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      document.removeEventListener("touchmove", hold);
      stop.current = null;
      setDragging(false);
      setOverBin(false);
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    document.addEventListener("touchmove", hold, { passive: false });
    stop.current = end;
  };

  return (
    <>
      <div ref={layer} data-sticker-layer className="pointer-events-none absolute inset-0 !m-0" style={{ zIndex: 30 }}>
        {width > 0 && list.map((s) => {
          const w = s.size * width;
          const active = editing && selected === s.key;
          return (
            <div key={s.key} data-sticker data-no-swipe
              onPointerDown={(e) => grab(e, s.key, false)}
              className={`absolute select-none ${editing ? "pointer-events-auto cursor-grab touch-none" : ""}`}
              style={{
                left: s.x * width - w / 2, top: top + s.y * width - (w * s.height) / s.width / 2,
                width: w, height: (w * s.height) / s.width, transform: `rotate(${s.rotation}deg)`,
                outline: active ? "1.5px dashed var(--primary)" : undefined, outlineOffset: 4,
                WebkitTouchCallout: "none",
              }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={s.url} alt="" draggable={false} className="pointer-events-none w-full h-full"
                style={{ filter: "drop-shadow(0 2px 4px rgba(0,0,0,0.3))" }} />
              {active && !dragging && (
                <span role="button" aria-label="Resize and turn" onPointerDown={(e) => grab(e, s.key, true)}
                  className="absolute -right-4 -bottom-4 w-8 h-8 rounded-full flex items-center justify-center touch-none"
                  style={{ backgroundColor: "var(--primary)", color: "var(--background)" }}>
                  <RotateCw size={14} />
                </span>
              )}
            </div>
          );
        })}
      </div>

      {editing && createPortal(
        <div ref={tray} data-no-swipe className="fixed inset-x-0 bottom-0 z-[90] pt-3"
          style={{ backgroundColor: "var(--card)", borderTop: "1px solid var(--border)", paddingBottom: "calc(env(safe-area-inset-bottom) + 12px)" }}>
          <div className="relative max-w-lg md:max-w-2xl mx-auto">
            <StickerTray onPick={add} onDone={() => { setSelected(null); onDone?.(); }} />
            {dragging && (
              <div className="absolute inset-0 -mt-3 flex flex-col items-center justify-center gap-1 text-xs font-semibold"
                style={{ backgroundColor: "var(--card)", color: overBin ? "var(--destructive)" : "var(--muted-foreground)" }}>
                <Trash2 size={overBin ? 30 : 22} />
                Drop here to remove
              </div>
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
