import { useEffect, type RefObject } from "react";
import { releaseVelocity, targetSlide, type Sample } from "@/lib/utils/reel";

const SETTLE_MS = 340;
const ease = (p: number) => 1 - Math.pow(1 - p, 3.2);

/** Can the long text under the finger still scroll the way it's being pushed? */
function textCanScroll(target: EventTarget | null, selector: string, dy: number): boolean {
  const box = (target as Element | null)?.closest?.(selector) as HTMLElement | null;
  if (!box || box.scrollHeight <= box.clientHeight + 1) return false;
  return dy < 0 ? box.scrollTop + box.clientHeight < box.scrollHeight - 1 : box.scrollTop > 0;
}

/**
 * Reels-style touch handling for a column of full-height slides: the reel stays
 * under the finger for as long as it's held, and on release glides to the next
 * or previous slide according to which way it was dragged.
 */
export function useReelDrag(ref: RefObject<HTMLElement | null>, active: boolean, innerScroll: string) {
  useEffect(() => {
    const el = ref.current;
    if (!active || !el) return;
    let startX = 0, startY = 0, startTop = 0, from = 0, frame = 0;
    // null = undecided, true = we move the reel, false = leave it to the browser
    let mine: boolean | null = false;
    let samples: Sample[] = [];

    const free = () => { el.style.scrollSnapType = ""; };

    const glide = (to: number) => {
      const begin = el.scrollTop, end = to * el.clientHeight, t0 = performance.now();
      const ms = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : SETTLE_MS;
      const tick = (now: number) => {
        const p = ms ? Math.min(1, Math.max(0, (now - t0) / ms)) : 1;
        el.scrollTop = begin + (end - begin) * ease(p);
        if (p < 1) frame = requestAnimationFrame(tick);
        else { frame = 0; free(); }
      };
      frame = requestAnimationFrame(tick);
    };

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) { mine = false; return; }
      // Catching a reel that's still gliding picks it up where it is.
      cancelAnimationFrame(frame);
      frame = 0;
      const t = e.touches[0];
      startX = t.clientX;
      startY = t.clientY;
      startTop = el.scrollTop;
      from = Math.round(startTop / el.clientHeight);
      samples = [{ t: e.timeStamp, y: t.clientY }];
      mine = null;
    };

    const onMove = (e: TouchEvent) => {
      if (mine === false) return;
      const t = e.touches[0];
      const dx = t.clientX - startX, dy = t.clientY - startY;
      if (mine === null) {
        if (dx === 0 && dy === 0) return;
        // Decided on the first movement: iOS won't hand a scroll over later.
        mine = e.cancelable && Math.abs(dy) >= Math.abs(dx) && !textCanScroll(e.target, innerScroll, dy);
        if (!mine) return free();
        el.style.scrollSnapType = "none";
      }
      if (e.cancelable) e.preventDefault();
      samples.push({ t: e.timeStamp, y: t.clientY });
      if (samples.length > 12) samples.shift();
      const max = el.scrollHeight - el.clientHeight;
      el.scrollTop = Math.max(0, Math.min(max, startTop - dy));
    };

    const onEnd = (e: TouchEvent) => {
      const held = mine === true;
      mine = false;
      if (!held) {
        // Touched without dragging: finish any glide that was interrupted.
        const at = el.scrollTop / el.clientHeight;
        if (el.style.scrollSnapType === "none") glide(Math.round(at));
        return;
      }
      const dy = e.changedTouches[0].clientY - startY;
      const count = Math.round(el.scrollHeight / el.clientHeight);
      const to = e.type === "touchcancel" ? from : targetSlide(from, dy, releaseVelocity(samples, e.timeStamp), count);
      glide(to);
    };

    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd);
    el.addEventListener("touchcancel", onEnd);
    return () => {
      cancelAnimationFrame(frame);
      free();
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onEnd);
    };
  }, [ref, active, innerScroll]);
}
