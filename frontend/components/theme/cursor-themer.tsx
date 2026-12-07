"use client";

// Themed mouse pointers (lib/pointer-images.ts). Draws the theme's three pointers
// to PNG at 1x and 2x when the theme or the "Themed cursor" switch changes, and
// hands them to CSS (globals.css, html[data-tt-cursor]). The OS then draws them
// like any pointer, so they never lag. Mouse/trackpad only; touch is untouched.

import { useEffect } from "react";
import { CARET_EVENT, caretFor, finePointer, themedCaretEnabled } from "@/lib/caret-styles";
import { THEMES } from "@/lib/themes";
import { THEME_POINTER, hotspot, outlineFor, pointerSvg, SIZE, type PointerKind } from "@/lib/pointer-images";

const KINDS: [PointerKind, string][] = [["arrow", "default"], ["hand", "pointer"], ["text", "text"]];

function png(svg: string, scale: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image(SIZE, SIZE);
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = c.height = SIZE * scale;
      const g = c.getContext("2d");
      if (!g) return reject(new Error("no canvas"));
      g.drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL("image/png"));
    };
    img.onerror = reject;
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  });
}

export function CursorThemer() {
  useEffect(() => {
    const root = document.documentElement;
    let run = 0;
    const sets = typeof CSS !== "undefined" && CSS.supports("cursor", 'image-set(url("a.png") 1x) 0 0, auto');

    const clear = () => {
      root.removeAttribute("data-tt-cursor");
      for (const [k] of KINDS) root.style.removeProperty(`--tt-cur-${k}`);
    };

    const apply = async () => {
      const mine = ++run;
      const theme = THEMES.find((t) => t.name === root.getAttribute("data-theme"));
      if (!theme || !themedCaretEnabled() || !finePointer()) return clear();
      const look = THEME_POINTER[theme.name];
      const fill = caretFor(theme.name)!.accent; // the accent, darkened/lightened if it would be faint
      try {
        const values = await Promise.all(KINDS.map(async ([kind, fallback]) => {
          const svg = pointerSvg(kind, look, fill, outlineFor(fill));
          const [one, two] = await Promise.all([png(svg, 1), png(svg, 2)]);
          const [x, y] = hotspot(kind, look);
          const image = sets ? `image-set(url("${one}") 1x, url("${two}") 2x)` : `url("${one}")`;
          return `${image} ${x} ${y}, ${fallback}`;
        }));
        if (mine !== run) return; // a newer theme won
        KINDS.forEach(([k], i) => root.style.setProperty(`--tt-cur-${k}`, values[i]));
        root.setAttribute("data-tt-cursor", "");
      } catch {
        if (mine === run) clear(); // keep the system pointers
      }
    };

    apply();
    const watch = new MutationObserver(apply);
    watch.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    window.addEventListener(CARET_EVENT, apply);
    const pointer = matchMedia("(pointer: fine)");
    pointer.addEventListener("change", apply);
    return () => {
      watch.disconnect();
      window.removeEventListener(CARET_EVENT, apply);
      pointer.removeEventListener("change", apply);
      clear();
    };
  }, []);
  return null;
}
