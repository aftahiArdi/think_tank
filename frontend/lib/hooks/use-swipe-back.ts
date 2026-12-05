import { useEffect, useRef } from "react";
import { haptics } from "@/lib/haptics";

// iOS gives standalone PWAs no system edge-swipe, so this recreates the
// interactive "drag from the left edge to go back" gesture for pushed pages.
const EDGE = 28;           // px from the left edge where the gesture may start
const COMMIT_RATIO = 0.35; // fraction of screen width that commits on release
const COMMIT_VELOCITY = 0.5; // px/ms — a quick flick commits even if short
const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";

/**
 * Attach to a page's root element. The page follows the finger (direct style
 * writes, no re-renders); releasing past the threshold slides it off and calls
 * `onBack`, otherwise it springs back.
 */
export function useSwipeBack<T extends HTMLElement>(onBack: () => void) {
  const ref = useRef<T | null>(null);
  const onBackRef = useRef(onBack);
  useEffect(() => { onBackRef.current = onBack; }, [onBack]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    let startX = 0;
    let startY = 0;
    let lastX = 0;
    let lastT = 0;
    let velocity = 0;
    // null = undecided, true = we own this horizontal drag, false = vertical scroll
    let tracking: boolean | null = null;
    let armed = false;

    const setX = (x: number, animate: boolean) => {
      el.style.transition = animate ? `transform 0.32s ${EASE}, box-shadow 0.32s ${EASE}` : "none";
      el.style.transform = x > 0 ? `translate3d(${x}px,0,0)` : "";
      el.style.boxShadow = x > 0 ? "-8px 0 24px rgba(0,0,0,0.35)" : "";
    };

    const onStart = (e: TouchEvent) => {
      const t = e.touches[0];
      armed = e.touches.length === 1 && t.clientX <= EDGE
        // a sticker being dragged near the edge is not a swipe back
        && !(e.target instanceof Element && e.target.closest("[data-no-swipe].touch-none"));
      if (!armed) return;
      startX = lastX = t.clientX;
      startY = t.clientY;
      lastT = e.timeStamp;
      velocity = 0;
      tracking = null;
    };

    const onMove = (e: TouchEvent) => {
      if (!armed || tracking === false) return;
      const t = e.touches[0];
      const dx = t.clientX - startX;
      const dy = t.clientY - startY;
      if (tracking === null) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        tracking = dx > 0 && Math.abs(dx) > Math.abs(dy);
        if (!tracking) return;
      }
      // We own the gesture now — stop the page scrolling under the finger.
      if (e.cancelable) e.preventDefault();
      const dt = e.timeStamp - lastT;
      if (dt > 0) velocity = (t.clientX - lastX) / dt;
      lastX = t.clientX;
      lastT = e.timeStamp;
      setX(Math.max(0, dx), false);
    };

    const onEnd = () => {
      if (!armed || !tracking) {
        armed = false;
        return;
      }
      armed = false;
      tracking = null;
      const dx = lastX - startX;
      const width = window.innerWidth;
      if (dx > width * COMMIT_RATIO || velocity > COMMIT_VELOCITY) {
        haptics.tap();
        setX(width, true);
        // Navigate once the slide-out finishes so it never cuts off mid-animation.
        window.setTimeout(() => onBackRef.current(), 220);
      } else {
        setX(0, true);
      }
    };

    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd, { passive: true });
    el.addEventListener("touchcancel", onEnd, { passive: true });
    return () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onEnd);
    };
  }, []);

  return ref;
}
