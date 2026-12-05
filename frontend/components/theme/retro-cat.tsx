"use client";

import { useEffect } from "react";
import { AWAY_MS, newCat, petCat, type CatAct } from "@/lib/cat";
import { haptics } from "@/lib/haptics";
import "./retro-cat.css";

// Retrofuture's cats are painted by the theme's CSS (on the title and on the
// Wrapped banner). This finds presses on them and lets a stand-in act them out.

type Home = "title" | "banner";
type Box = { left: number; top: number; width: number; height: number };

const ART: Record<Home, string> = {
  title: "/themes/orn/retro-cat.webp",
  banner: "/themes/orn/retro-bigcat.webp",
};

/** Where the theme draws the cat on this element. Mirrors themes-artists.css. */
function catBox(home: Home, el: Element): Box {
  const r = el.getBoundingClientRect();
  if (home === "title") return { left: r.left, top: r.top + (r.height - 34) / 2, width: 34, height: 34 };
  const height = r.height * 0.78;
  const width = (height * 130) / 122;
  return { left: r.right - 14 - width, top: r.top + (r.height - height) / 2, width, height };
}

const at = (x = 0, y = 0, sx = 1, sy = 1, turn = 0) =>
  ({ transform: `translate(${x}px, ${y}px) rotate(${turn}deg) scale(${sx}, ${sy})` });

const TRICK: Record<Exclude<CatAct, "flee">, { frames: Keyframe[]; ms: number; bits?: string[] }> = {
  hop: { ms: 650, frames: [at(), at(0, 3, 1.15, 0.8), at(0, -22, 0.92, 1.1), at(0, 0, 1.12, 0.86), at(0, -7), at()], bits: ["!"] },
  love: { ms: 1100, frames: [at(), at(0, 0, 1.14, 1.14, -8), at(0, 0, 1.1, 1.1, 8), at(0, 0, 1.14, 1.14, -5), at()], bits: ["♥", "♥", "♥"] },
  wiggle: { ms: 800, frames: [at(), at(-5, 0, 1, 1, -16), at(5, 0, 1, 1, 16), at(-4, 0, 1, 1, -12), at(4, 0, 1, 1, 12), at()], bits: ["♪", "♫"] },
  flip: { ms: 800, frames: [at(), at(0, 3, 1.15, 0.82), at(0, -26, 1, 1, 180), at(0, -14, 1, 1, 360), at(0, 0, 1.1, 0.9, 360), at(0, 0, 1, 1, 360)], bits: ["✦", "✦"] },
  squish: { ms: 900, frames: [at(), at(0, 0, 1.35, 0.6), at(0, 0, 1.3, 0.65), at(0, 0, 0.88, 1.2), at(0, 0, 1.06, 0.95), at()], bits: ["prr"] },
  nap: { ms: 1900, frames: [at(), at(0, 2, 1.1, 0.82, -10), at(0, 3, 1.13, 0.78, -10), at(0, 2, 1.1, 0.82, -10), at(0, 3, 1.13, 0.78, -10), at()], bits: ["z", "z", "Z"] },
};

export function RetroCat() {
  useEffect(() => {
    const root = document.documentElement;
    let cat = newCat();
    let actor: HTMLElement | null = null;
    const timers = new Set<number>();
    const later = (ms: number, run: () => void) => {
      const id = window.setTimeout(() => { timers.delete(id); run(); }, ms);
      timers.add(id);
    };
    const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const leave = () => {
      actor?.remove();
      actor = null;
      root.removeAttribute("data-cat");
    };
    const stand = (home: Home, box: Box) => {
      actor?.remove();
      const el = document.createElement("div");
      el.className = "tt-cat-actor";
      el.setAttribute("aria-hidden", "true");
      el.dataset.home = home;
      Object.assign(el.style, {
        left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`,
        backgroundImage: `url(${ART[home]})`,
      });
      document.body.appendChild(el);
      actor = el;
      return el;
    };
    const float = (box: Box, text: string, i: number) => later(i * 220, () => {
      const el = document.createElement("span");
      el.className = "tt-cat-bit";
      el.textContent = text;
      el.setAttribute("aria-hidden", "true");
      el.style.left = `${box.left + box.width * (0.35 + 0.25 * (i % 3))}px`;
      el.style.top = `${box.top + box.height * 0.1}px`;
      document.body.appendChild(el);
      const drift = (i % 2 ? 1 : -1) * 10;
      el.animate(
        [{ opacity: 0, transform: "translate(0, 6px) scale(0.6)" }, { opacity: 1, offset: 0.25 },
          { opacity: 0, transform: `translate(${drift}px, -30px) scale(1.15)` }],
        { duration: 900, easing: "ease-out", fill: "forwards" },
      ).finished.finally(() => el.remove());
    });

    const trick = (home: Home, box: Box, act: Exclude<CatAct, "flee">) => {
      const { frames, ms, bits } = TRICK[act];
      bits?.forEach((b, i) => float(box, b, i));
      if (calm()) return;
      root.setAttribute("data-cat", home);
      const el = stand(home, box);
      el.animate(frames, { duration: ms, easing: "ease-in-out" }).finished
        .then(() => { if (actor === el) leave(); })
        .catch(() => {});
    };

    /** Hops along from one x offset to another. */
    const dash = (from: number, to: number) => {
      const steps = 10;
      return Array.from({ length: steps + 1 }, (_, i) =>
        at(from + ((to - from) * i) / steps, i % 2 ? -14 : 0, to > from ? -1 : 1, i % 2 ? 1.06 : 0.92));
    };

    const flee = (home: Home, box: Box) => {
      root.setAttribute("data-cat", "title banner"); // there is only one of it
      float(box, "!!", 0);
      const el = stand(home, box);
      const off = window.innerWidth - box.left + 20;
      el.animate(calm() ? [{ opacity: 1 }, { opacity: 0 }] : [at(), at(0, -18), ...dash(0, off)],
        { duration: 1200, easing: "ease-in", fill: "forwards" });
      later(AWAY_MS - 2000, () => {
        const place = document.querySelector(home === "title" ? ".tt-title" : ".tt-banner");
        if (!place || root.dataset.theme !== "retrofuture") return leave();
        const to = catBox(home, place);
        const back = stand(home, to);
        const from = -(to.left + to.width + 20);
        back.animate(calm() ? [{ opacity: 0 }, { opacity: 1 }] : [...dash(from, 0), at()],
          { duration: 1700, easing: "ease-out", fill: "both" })
          .finished.then(() => { if (actor === back) { leave(); float(to, "♥", 0); } })
          .catch(() => {});
      });
      later(AWAY_MS, leave);
    };

    const onClick = (e: MouseEvent) => {
      if (root.dataset.theme !== "retrofuture" || e.detail === 0) return;
      const target = e.target instanceof Element ? e.target : null;
      const el = target?.closest(".tt-title, .tt-banner");
      if (!el) return;
      const home: Home = el.classList.contains("tt-banner") ? "banner" : "title";
      const box = catBox(home, el);
      if (e.clientX < box.left - 8 || e.clientX > box.left + box.width + 8) return;
      const result = petCat(cat, Date.now());
      if (!result.act) return; // it's away: the banner behaves as usual
      cat = result.cat;
      e.preventDefault();
      e.stopPropagation();
      haptics.tap();
      if (result.act === "flee") flee(home, box);
      else trick(home, box, result.act);
    };

    // On window, ahead of React's own listeners, so petting never opens Wrapped.
    window.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("click", onClick, true);
      timers.forEach(clearTimeout);
      leave();
    };
  }, []);
  return null;
}
