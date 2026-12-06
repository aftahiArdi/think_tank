"use client";

import { titleColours } from "@/lib/media";
import { useEffect, useRef, useState, useCallback } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { noteInAppNavigation } from "@/lib/go-back";
import { ChevronDown, Pause, Play, SkipBack, SkipForward, RotateCcw, RotateCw, X, Music2 } from "lucide-react";
import {
  close, pause, playerAudio, resume, seek, seekBy, skip, toggle, usePlayer, type Track, restoreSession } from "@/lib/player";
import { haptics } from "@/lib/haptics";

function fmt(s: number) {
  if (!Number.isFinite(s) || s < 0) return "0:00";
  const m = Math.floor(s / 60);
  return `${m}:${Math.floor(s % 60).toString().padStart(2, "0")}`;
}


export function Artwork({ track, size, radius }: { track: Pick<Track, "artwork" | "title">; size: number | string; radius: number }) {
  const [failed, setFailed] = useState(false);
  const style = { width: size, height: size, borderRadius: radius, flexShrink: 0 } as const;
  if (track.artwork && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={track.artwork} alt="" draggable={false} onError={() => setFailed(true)}
        className="object-cover select-none" style={{ ...style, backgroundColor: "var(--muted)" }} />
    );
  }
  return (
    <div className="flex items-center justify-center" style={{ ...style, background: themeCover(track.title), boxShadow: "inset 0 0 0 1px var(--border)" }}>
      <Music2 size={typeof size === "number" ? Math.round(size * 0.42) : 72} color="var(--primary)" strokeWidth={1.75} />
    </div>
  );
}

/** A stand-in cover made of the theme's own colours: its highlight colour (--primary; --accent is only a hover tint) washed over its
 *  card colour, the strength and angle varying per song so a grid of them isn't
 *  uniform. Follows the theme live, and reads in light and dark themes alike
 *  because the note is drawn in the accent on a pale wash of it. */
function themeCover(title: string): string {
  let h = 0;
  for (let i = 0; i < title.length; i++) h = (h * 31 + title.charCodeAt(i)) >>> 0;
  const strong = 18 + (h % 15);          // 18–32% accent
  const angle = 120 + ((h >> 4) % 90);   // 120–209deg
  return `linear-gradient(${angle}deg, color-mix(in oklab, var(--primary) ${strong}%, var(--card)), color-mix(in oklab, var(--primary) ${Math.round(strong / 3)}%, var(--card)))`;
}

/**
 * Drives progress visuals from audio.currentTime once per frame while playing,
 * writing straight to the DOM. No React state changes per frame, so nothing
 * else re-renders and the bar never stutters.
 */
function useProgressFrames(
  draw: (time: number, duration: number) => void,
  active: boolean,
) {
  const drawRef = useRef(draw);
  useEffect(() => { drawRef.current = draw; });
  useEffect(() => {
    const a = playerAudio();
    if (!a) return;
    const once = () => drawRef.current(a.currentTime, a.duration);
    once();
    a.addEventListener("seeked", once);
    a.addEventListener("durationchange", once);
    let raf = 0;
    const loop = () => { once(); raf = requestAnimationFrame(loop); };
    if (active) raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      a.removeEventListener("seeked", once);
      a.removeEventListener("durationchange", once);
    };
  }, [active]);
}

function PlayIcon({ playing, size }: { playing: boolean; size: number }) {
  return playing
    ? <Pause size={size} fill="currentColor" strokeWidth={0} />
    : <Play size={size} fill="currentColor" strokeWidth={0} style={{ marginLeft: size * 0.1 }} />;
}

function Scrubber({ duration, playing }: { duration: number; playing: boolean }) {
  const fillRef = useRef<HTMLDivElement>(null);
  const knobRef = useRef<HTMLDivElement>(null);
  const nowRef = useRef<HTMLSpanElement>(null);
  const leftRef = useRef<HTMLSpanElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const dragging = useRef<number | null>(null); // fraction while the finger is down
  const [held, setHeld] = useState(false);

  const paint = useCallback((time: number, dur: number) => {
    const d = Number.isFinite(dur) && dur > 0 ? dur : 0;
    const f = dragging.current ?? (d ? Math.min(time / d, 1) : 0);
    if (fillRef.current) fillRef.current.style.transform = `scaleX(${f})`;
    if (knobRef.current) knobRef.current.style.left = `${f * 100}%`;
    if (nowRef.current) nowRef.current.textContent = fmt(f * d);
    if (leftRef.current) leftRef.current.textContent = d ? `-${fmt(d - f * d)}` : "--:--";
  }, []);
  useProgressFrames(paint, playing || held);

  const fractionAt = (clientX: number) => {
    const r = trackRef.current!.getBoundingClientRect();
    return Math.min(Math.max((clientX - r.left) / r.width, 0), 1);
  };

  return (
    <div>
      <div
        ref={trackRef}
        className="relative h-7 flex items-center cursor-pointer touch-none"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          dragging.current = fractionAt(e.clientX);
          setHeld(true);
        }}
        onPointerMove={(e) => { if (dragging.current != null) dragging.current = fractionAt(e.clientX); }}
        onPointerUp={(e) => {
          if (dragging.current == null) return;
          const f = fractionAt(e.clientX);
          dragging.current = null;
          setHeld(false);
          if (duration) seek(f * duration);
        }}
        onPointerCancel={() => { dragging.current = null; setHeld(false); }}
        role="slider"
        aria-label="Position"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
      >
        <div className="relative w-full rounded-full overflow-hidden transition-[height] duration-150"
          style={{ height: held ? 7 : 4, backgroundColor: "color-mix(in srgb, var(--foreground) 18%, transparent)" }}>
          <div ref={fillRef} className="absolute inset-0 origin-left will-change-transform"
            style={{ backgroundColor: "var(--foreground)", transform: "scaleX(0)" }} />
        </div>
        <div ref={knobRef} className="absolute top-1/2 rounded-full pointer-events-none transition-[width,height,opacity] duration-150"
          style={{
            width: held ? 18 : 10, height: held ? 18 : 10, opacity: held ? 1 : 0.9,
            transform: "translate(-50%, -50%)", backgroundColor: "var(--foreground)", left: 0,
            boxShadow: "0 1px 6px rgba(0,0,0,0.35)",
          }} />
      </div>
      <div className="flex justify-between text-[11px] tabular-nums -mt-0.5" style={{ color: "var(--muted-foreground)" }}>
        <span ref={nowRef}>0:00</span>
        <span ref={leftRef}>--:--</span>
      </div>
    </div>
  );
}

/**
 * The song's colours, drifting slowly behind frosted glass, like Apple Music.
 * Cheap on purpose: each glow is a radial gradient painted once into its own
 * layer and only moved (transform), so the GPU composites it and nothing is
 * blurred or repainted per frame. Still under Reduce Motion.
 */
function Ambient({ colours, artwork }: { colours: string[]; artwork: string | null }) {
  const c = (i: number) => colours[i % colours.length];
  return (
    <div aria-hidden className="absolute inset-0 overflow-hidden pointer-events-none">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className={`tt-glow tt-glow-${i}`}
          style={{ background: `radial-gradient(circle at center, ${c(i)} 0%, color-mix(in srgb, ${c(i)} 45%, transparent) 38%, transparent 68%)` }} />
      ))}
      {artwork && (
        // The cover itself, heavily blurred: texture over the colour. Static, so
        // the blur is drawn once.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={artwork} alt="" className="absolute inset-0 w-full h-full object-cover"
          onError={(e) => { e.currentTarget.style.display = "none"; }}
          style={{ filter: "blur(60px) saturate(1.5)", opacity: 0.3, transform: "scale(1.3) translateZ(0)" }} />
      )}
      {/* Frosted glass: keeps text readable in every theme. */}
      <div className="absolute inset-0"
        style={{ background: "linear-gradient(180deg, color-mix(in srgb, var(--background) 22%, transparent) 0%, color-mix(in srgb, var(--background) 38%, transparent) 55%, color-mix(in srgb, var(--background) 62%, transparent) 100%)" }} />
    </div>
  );
}

interface SheetDrag {
  id: number;
  y0: number;
  dy: number;
  /** Past the tap threshold: the sheet is following the finger. */
  active: boolean;
  /** Recent positions, for the release velocity. */
  samples: { y: number; t: number }[];
  frame: number;
}

function FullPlayer({ onClose }: { onClose: () => void }) {
  const p = usePlayer();
  const [shown, setShown] = useState(false);
  const sheetRef = useRef<HTMLDivElement>(null);
  const shadeRef = useRef<HTMLDivElement>(null);
  const drag = useRef<SheetDrag | null>(null);
  const closing = useRef(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(id);
  }, []);

  // Slide the sheet away from wherever it is now (a finger may have left it
  // half way down), at a speed matched to the distance left, then unmount.
  const dismiss = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    const sheet = sheetRef.current, shade = shadeRef.current;
    const h = sheet?.offsetHeight || window.innerHeight;
    const at = drag.current?.dy ?? 0;
    const ms = Math.round(Math.max(160, Math.min(320, 320 * (1 - at / h))));
    if (sheet) {
      sheet.style.transition = `transform ${ms}ms cubic-bezier(0.32, 0.72, 0, 1)`;
      sheet.style.transform = "translateY(100%)";
    }
    if (shade) {
      shade.style.transition = `opacity ${ms}ms ease-out`;
      shade.style.opacity = "0";
    }
    setTimeout(onClose, ms + 20);
  }, [onClose]);

  // Swipe down to close. The sheet follows the finger 1:1 (styles written
  // straight to the DOM, once per frame), and closes on a long enough drag or
  // a quick flick. touch-action: none keeps iOS from claiming the gesture as a
  // scroll half way through, and a cancelled touch settles the sheet instead
  // of leaving it stuck.
  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current || closing.current || !e.isPrimary) return;
    if ((e.target as HTMLElement).closest("[data-no-drag]")) return;
    drag.current = { id: e.pointerId, y0: e.clientY, dy: 0, active: false, samples: [{ y: e.clientY, t: e.timeStamp }], frame: 0 };
  };
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    const dy = Math.max(0, e.clientY - d.y0);
    if (!d.active) {
      if (dy < 6) return; // still a tap: leave buttons working
      d.active = true;
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
      if (sheetRef.current) sheetRef.current.style.transition = "none";
      if (shadeRef.current) shadeRef.current.style.transition = "none";
    }
    d.dy = dy;
    d.samples.push({ y: e.clientY, t: e.timeStamp });
    if (d.samples.length > 8) d.samples.shift();
    if (!d.frame) {
      d.frame = requestAnimationFrame(() => {
        d.frame = 0;
        const sheet = sheetRef.current;
        if (!sheet || drag.current !== d) return;
        sheet.style.transform = `translate3d(0, ${d.dy}px, 0)`;
        if (shadeRef.current) shadeRef.current.style.opacity = String(Math.max(0, 1 - d.dy / sheet.offsetHeight));
      });
    }
  };
  const onEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    if (d.frame) cancelAnimationFrame(d.frame);
    if (!d.active) { drag.current = null; return; }
    // Speed over the last 100 ms only: a drag that paused before letting go
    // settles back, a swipe still moving down closes.
    // The release counts too, so a finger that stopped before lifting reads 0.
    d.samples.push({ y: e.clientY || d.samples[d.samples.length - 1].y, t: e.timeStamp });
    const last = d.samples[d.samples.length - 1];
    const first = d.samples.find((p) => p.t >= last.t - 100) ?? last;
    const velocity = last.t > first.t ? (last.y - first.y) / (last.t - first.t) : 0; // px per ms
    const h = sheetRef.current?.offsetHeight || window.innerHeight;
    if (d.dy > h * 0.25 || (velocity > 0.3 && d.dy > 24)) {
      dismiss();
    } else {
      const sheet = sheetRef.current, shade = shadeRef.current;
      if (sheet) {
        sheet.style.transition = "transform 280ms cubic-bezier(0.32, 0.72, 0, 1)";
        sheet.style.transform = "translate3d(0, 0, 0)";
      }
      if (shade) {
        shade.style.transition = "opacity 280ms ease-out";
        shade.style.opacity = "1";
      }
    }
    drag.current = null;
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") dismiss();
      if (e.key === " " && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
        e.preventDefault();
        toggle();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dismiss]);
  if (!p.track) return null;
  const t = p.track;
  const hasQueue = p.queue.length > 1;

  return (
    <div className="fixed inset-0 z-[90]" role="dialog" aria-label="Now playing">
      <div ref={shadeRef} className="absolute inset-0 transition-opacity duration-300"
        style={{ backgroundColor: "rgba(0,0,0,0.5)", opacity: shown ? 1 : 0 }} onClick={dismiss} />
      <div
        ref={sheetRef}
        className="absolute inset-0 overflow-hidden flex flex-col"
        style={{
          backgroundColor: "var(--background)",
          transform: shown ? "translate3d(0, 0, 0)" : "translate3d(0, 100%, 0)",
          transition: "transform 320ms cubic-bezier(0.32, 0.72, 0, 1)",
          willChange: "transform",
          touchAction: "none",
          overscrollBehavior: "contain",
        }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onEnd}
        onPointerCancel={onEnd}
        // Only the sheet's own capture: taking the touch over from the child that
        // was touched first fires this on that child, and it bubbles up here.
        onLostPointerCapture={(e) => { if (e.target === e.currentTarget) onEnd(e); }}
      >
        <Ambient colours={t.palette?.length ? t.palette : titleColours(t.title)} artwork={t.artwork} />
        <div className="relative flex-1 flex flex-col max-w-md w-full mx-auto px-7"
          style={{ paddingTop: "calc(env(safe-area-inset-top) + 10px)", paddingBottom: "max(28px, env(safe-area-inset-bottom))" }}>
          <div className="flex items-center justify-between h-11">
            <button onClick={dismiss} aria-label="Close player" className="tap w-10 h-10 -ml-2 flex items-center justify-center rounded-full"
              style={{ color: "var(--foreground)" }}>
              <ChevronDown size={26} />
            </button>
            <div className="w-10 h-1.5 rounded-full" style={{ backgroundColor: "color-mix(in srgb, var(--foreground) 25%, transparent)" }} />
            <Link href={`/ideas/${t.ideaId}`} onClick={dismiss} className="text-xs font-medium px-2 py-1 rounded-lg"
              style={{ color: "var(--muted-foreground)" }}>
              Open note
            </Link>
          </div>

          <div className="flex-1 flex items-center justify-center py-6 min-h-0">
            <div className="w-full aspect-square max-h-full transition-transform duration-500"
              style={{
                transform: p.playing ? "scale(1)" : "scale(0.86)",
                transitionTimingFunction: "cubic-bezier(0.34, 1.4, 0.64, 1)",
                boxShadow: "0 24px 60px -20px rgba(0,0,0,0.6)", borderRadius: 18,
              }}>
              <Artwork track={t} size="100%" radius={18} />
            </div>
          </div>

          <div className="mb-4 min-w-0">
            <p className="text-xl font-semibold truncate" style={{ color: "var(--foreground)" }}>{t.title}</p>
            <p className="text-base truncate" style={{ color: "var(--muted-foreground)" }}>{t.artist || "Think Tank"}</p>
          </div>

          <div data-no-drag>
            <Scrubber duration={p.duration} playing={p.playing} />
          </div>

          {p.error && (
            <p className="text-xs mt-2" style={{ color: "#ef4444" }}>This file couldn&apos;t be played.</p>
          )}

          <div data-no-drag className="flex items-center justify-between mt-5">
            <button onClick={() => { haptics.tap(); seekBy(-15); }} aria-label="Back 15 seconds"
              className="tap w-12 h-12 flex items-center justify-center rounded-full" style={{ color: "var(--foreground)" }}>
              <RotateCcw size={22} />
            </button>
            <button onClick={() => { haptics.tap(); skip("prev"); }} aria-label="Previous"
              className="tap w-14 h-14 flex items-center justify-center rounded-full" style={{ color: "var(--foreground)" }}>
              <SkipBack size={28} fill="currentColor" strokeWidth={1.5} strokeLinejoin="round" />
            </button>
            <button onClick={() => { haptics.tap(); toggle(); }} aria-label={p.playing ? "Pause" : "Play"}
              className="tap w-[72px] h-[72px] flex items-center justify-center rounded-full active:scale-95 transition-transform"
              style={{ backgroundColor: "var(--foreground)", color: "var(--background)" }}>
              {p.buffering && p.playing
                ? <span className="w-7 h-7 rounded-full border-[3px] animate-spin" style={{ borderColor: "currentColor", borderTopColor: "transparent" }} />
                : <PlayIcon playing={p.playing} size={30} />}
            </button>
            <button onClick={() => { haptics.tap(); skip("next"); }} aria-label="Next" disabled={!hasQueue || p.index >= p.queue.length - 1}
              className="tap w-14 h-14 flex items-center justify-center rounded-full disabled:opacity-30" style={{ color: "var(--foreground)" }}>
              <SkipForward size={28} fill="currentColor" strokeWidth={1.5} strokeLinejoin="round" />
            </button>
            <button onClick={() => { haptics.tap(); seekBy(15); }} aria-label="Forward 15 seconds"
              className="tap w-12 h-12 flex items-center justify-center rounded-full" style={{ color: "var(--foreground)" }}>
              <RotateCw size={22} />
            </button>
          </div>
          {hasQueue && (
            <p className="text-center text-[11px] mt-3 tabular-nums" style={{ color: "var(--muted-foreground)" }}>
              {p.index + 1} of {p.queue.length} in this note
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

/** Floating "now playing" bar. Rendered once in the root layout. */
export function PlayerBar() {
  const p = usePlayer();
  const pathname = usePathname();
  const [expanded, setExpanded] = useState(false);
  const lineRef = useRef<HTMLDivElement>(null);

  // A full page load (refresh, browser back past the first page) brings back
  // the song that was playing, at the same spot.
  useEffect(() => { restoreSession(); }, []);

  // Lets the Back buttons know there is in-app history behind this page.
  const firstPath = useRef(pathname);
  useEffect(() => {
    if (pathname !== firstPath.current) { firstPath.current = pathname; noteInAppNavigation(); }
  }, [pathname]);

  // Room at the end of every page so the bar never covers the last thing on it.
  useEffect(() => {
    document.documentElement.classList.toggle("tt-has-player", !!p.track);
  }, [p.track]);

  const drawLine = useCallback((time: number, dur: number) => {
    const f = Number.isFinite(dur) && dur > 0 ? Math.min(time / dur, 1) : 0;
    if (lineRef.current) lineRef.current.style.transform = `scaleX(${f})`;
  }, []);
  useProgressFrames(drawLine, p.playing && !expanded);

  if (!p.track) return null;
  const t = p.track;
  // The home screen has the tab bar at the bottom; sit just above it.
  const onHome = pathname === "/";

  return (
    <>
      <div
        className="fixed left-0 right-0 z-40 flex justify-center px-3 pointer-events-none animate-in fade-in-0 slide-in-from-bottom-4 duration-300"
        style={{ bottom: onHome ? "calc(max(20px, env(safe-area-inset-bottom)) + 70px)" : "max(14px, env(safe-area-inset-bottom))" }}
      >
        <div className="tt-glass pointer-events-auto relative w-full max-w-md rounded-2xl overflow-hidden flex items-center gap-3 pl-2 pr-1.5 h-[60px]">
          <button onClick={() => { haptics.tap(); setExpanded(true); }}
            className="relative z-[1] flex items-center gap-3 flex-1 min-w-0 text-left h-full" aria-label="Open player">
            <Artwork track={t} size={44} radius={10} />
            <span className="min-w-0 flex-1">
              <span className="block text-[13.5px] font-semibold truncate" style={{ color: "var(--foreground)" }}>{t.title}</span>
              <span className="block text-xs truncate" style={{ color: "var(--muted-foreground)" }}>
                {p.error ? "Couldn't play this file" : t.artist || "Think Tank"}
              </span>
            </span>
          </button>
          <button onClick={() => { haptics.tap(); if (p.playing) pause(); else void resume(); }}
            aria-label={p.playing ? "Pause" : "Play"}
            className="tap relative z-[1] w-11 h-11 flex items-center justify-center rounded-full flex-shrink-0" style={{ color: "var(--foreground)" }}>
            {p.buffering && p.playing
              ? <span className="w-5 h-5 rounded-full border-2 animate-spin" style={{ borderColor: "currentColor", borderTopColor: "transparent" }} />
              : <PlayIcon playing={p.playing} size={22} />}
          </button>
          {p.playing && p.queue.length > 1 && p.index < p.queue.length - 1 ? (
            <button onClick={() => { haptics.tap(); skip("next"); }} aria-label="Next"
              className="tap relative z-[1] w-10 h-10 flex items-center justify-center rounded-full flex-shrink-0" style={{ color: "var(--foreground)" }}>
              <SkipForward size={20} fill="currentColor" strokeWidth={1.5} strokeLinejoin="round" />
            </button>
          ) : !p.playing ? (
            <button onClick={() => { haptics.tap(); close(); }} aria-label="Close player"
              className="tap relative z-[1] w-10 h-10 flex items-center justify-center rounded-full flex-shrink-0" style={{ color: "var(--muted-foreground)" }}>
              <X size={18} />
            </button>
          ) : null}
          {/* A hint of the song's colour in the glass. Deliberately NOT the first
              child: many themes paint `.tt-glass>div:first-child` solid (their
              active-tab pill), which turned this into an opaque slab over the
              song. Content sits above it on z-[1]. */}
          <div aria-hidden className="absolute inset-0 z-0 pointer-events-none" style={{
            background: `linear-gradient(100deg, color-mix(in srgb, ${(t.palette?.length ? t.palette : titleColours(t.title))[0]} 30%, transparent), transparent 70%)`,
          }} />
          <div className="absolute left-3 right-3 bottom-0 z-[1] h-[2px] rounded-full overflow-hidden"
            style={{ backgroundColor: "color-mix(in srgb, var(--foreground) 12%, transparent)" }}>
            <div ref={lineRef} className="h-full origin-left will-change-transform"
              style={{ backgroundColor: "var(--foreground)", transform: "scaleX(0)" }} />
          </div>
        </div>
      </div>
      {expanded && <FullPlayer onClose={() => setExpanded(false)} />}
    </>
  );
}
