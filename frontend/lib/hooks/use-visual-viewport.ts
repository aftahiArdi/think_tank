import { useEffect, useState } from "react";

// Keeps sheets/dialogs above the on-screen keyboard (iOS and modern Android).
//
// How much to lift a `position: fixed; bottom: 0` element is measured, not
// assumed: a hidden fixed probe at bottom 0 shows where "bottom" actually is,
// and the visual viewport shows where the visible area ends. The difference is
// the lift. Older iOS leaves fixed bottom under the keyboard (lift = keyboard
// height); some versions/modes already move it (lift = 0). Assuming the first
// on a device that does the second lifted the sheet twice, pushing the text
// box off the top of the screen.
//
// `visibleHeight` is the height of the area you can actually see.
export function useVisualViewport() {
  const [state, setState] = useState({ keyboardInset: 0, visibleHeight: 0 });

  useEffect(() => {
    if (typeof window === "undefined" || !window.visualViewport) return;
    const vv = window.visualViewport;
    const probe = document.createElement("div");
    probe.setAttribute("aria-hidden", "true");
    probe.style.cssText = "position:fixed;left:0;bottom:0;width:0;height:0;pointer-events:none;visibility:hidden";
    document.body.appendChild(probe);

    let raf = 0;
    const measure = () => {
      const fixedBottom = probe.getBoundingClientRect().top;
      const visibleBottom = vv.offsetTop + vv.height;
      const inset = Math.max(0, Math.round(fixedBottom - visibleBottom));
      const visibleHeight = Math.round(vv.height);
      setState((s) =>
        s.keyboardInset === inset && s.visibleHeight === visibleHeight ? s : { keyboardInset: inset, visibleHeight },
      );
    };
    const update = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    };
    // iOS sometimes settles a beat after the keyboard animation.
    const later = () => { update(); setTimeout(update, 300); };

    measure();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    document.addEventListener("focusin", later);
    document.addEventListener("focusout", later);
    return () => {
      cancelAnimationFrame(raf);
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      document.removeEventListener("focusin", later);
      document.removeEventListener("focusout", later);
      probe.remove();
    };
  }, []);

  return state;
}

/** Pixels to lift a fixed bottom element so it sits above the keyboard. */
export function useKeyboardInset(): number {
  return useVisualViewport().keyboardInset;
}
