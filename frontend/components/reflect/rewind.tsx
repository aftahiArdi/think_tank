"use client";

// Rewind: a full-screen, swipe-up feed of your own old notes. It opens on notes
// from exactly 1/3/6/12 months ago, then keeps going with random ones from your
// whole history. Each note has a "reply to past you" box; the reply is saved as
// a new note linked to the old one.
//
// Loaded only when opened (dynamic import), fetched 8 notes at a time, next
// batch requested when you're 3 from the end. Images use the 1080px thumbnails.

import { IconBadge } from "@/components/ui/icon-badge";
import { PromptLine } from "@/components/ideas/prompt-line";
import { feedViewState } from "@/lib/feed-view-state";
import { useReelDrag } from "@/lib/hooks/use-reel-drag";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { X, CornerDownRight, ArrowUpRight, Loader2, MapPin, MessageCircle, ChevronUp, ChevronDown, Mic, Video } from "lucide-react";
import { toast } from "sonner";
import { fetchIdea, fetchRewind, fetchThread, markCapsuleSeen, type RewindItem } from "@/lib/api";
import { mutate as globalMutate } from "swr";
import { getReplyDraft, setReplyDraft } from "@/lib/reply-draft";
import { fetchFix } from "@/lib/hooks/use-location";
import { thumbUrl } from "@/lib/utils/thumb";
import { haptics } from "@/lib/haptics";
import { SmearCaret } from "@/components/ideas/smear-caret";
import { useKeyboardInset } from "@/lib/hooks/use-visual-viewport";

function agoLabel(ts: string): string {
  const then = new Date(ts.replace(" ", "T"));
  const days = Math.floor((Date.now() - then.getTime()) / 86400000);
  if (days < 7) return `${days} days ago`;
  if (days < 35) return `${Math.floor(days / 7)} week${days < 14 ? "" : "s"} ago`;
  if (days < 365) return `${Math.floor(days / 30.4)} month${days < 61 ? "" : "s"} ago`;
  const y = Math.floor(days / 365);
  return `${y} year${y > 1 ? "s" : ""} ago`;
}

function fullDate(ts: string): string {
  const d = new Date(ts.replace(" ", "T"));
  return d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" }) +
    " · " + d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

function ReplyBox({ ideaId, onSend }: { ideaId: number; onSend: (text: string) => void }) {
  // Starts open with the saved text if you'd started replying to this note.
  const [text, setTextState] = useState(() => getReplyDraft(ideaId));
  const [open, setOpen] = useState(() => !!text);
  const setText = (t: string) => {
    setTextState(t);
    setReplyDraft(ideaId, t);
  };

  if (!open) {
    return (
      <button
        onClick={() => { haptics.tap(); setOpen(true); }}
        className="tt-panel tt-reply w-full flex items-center gap-2 rounded-2xl px-4 py-3 text-left text-sm active:scale-[0.99] transition-transform"
        style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)", color: "var(--muted-foreground)" }}
      >
        <CornerDownRight size={15} />
        {text.trim() ? <span className="truncate">Draft: {text.trim()}</span> : "Reply to past you…"}
      </button>
    );
  }

  const send = () => {
    if (!text.trim()) return;
    onSend(text.trim());
    setText("");
    setOpen(false);
  };

  return <ReplyComposer text={text} setText={setText} send={send} close={() => setOpen(false)} />;
}

// The open composer is its own component so only it tracks the keyboard: every
// slide used to run a viewport listener (and a forced layout per event) while
// its reply box sat closed, which made long Rewind sessions stutter.
function ReplyComposer({ text, setText, send, close }: {
  text: string; setText: (t: string) => void; send: () => void; close: () => void;
}) {
  const setOpen = (v: boolean) => { if (!v) close(); };
  const ref = useRef<HTMLTextAreaElement>(null);
  // The composer docks just above the on-screen keyboard (iOS doesn't move
  // fixed/scroll-snapped content out of the keyboard's way by itself).
  const keyboard = useKeyboardInset();

  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    void fetchFix(); // so the reply can record where it was written
  }, []);

  // Portalled to <body> so no transformed/filtered ancestor can trap the
  // fixed positioning. Tapping the dimmed area closes it (the draft is kept).
  return createPortal(
    <>
      <div className="fixed inset-0 z-[70]" style={{ backgroundColor: "rgba(0,0,0,0.45)" }}
        onClick={() => setOpen(false)} />
      <div className="fixed left-0 right-0 z-[71] px-3"
        style={{
          bottom: keyboard > 0 ? keyboard + 8 : "max(12px, env(safe-area-inset-bottom))",
          transition: "bottom 0.15s ease",
        }}>
    <div className="tt-panel max-w-lg mx-auto rounded-2xl p-2 animate-in fade-in-0 slide-in-from-bottom-2 duration-200"
      style={{ backgroundColor: "var(--popover)", border: "1px solid var(--border)" }}>
      <div className="relative">
        <textarea
          ref={ref}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation(); // keep ↑/↓/j/k for the textarea, not the feed
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); }
            if (e.key === "Escape") { e.preventDefault(); setOpen(false); }
          }}
          rows={3}
          placeholder="How do you see this now?"
          className="tt-bare-input w-full resize-none bg-transparent px-2.5 py-2 text-[15px] leading-relaxed outline-none focus-visible:outline-none"
          style={{ color: "var(--foreground)", outline: "none" }}
        />
        <SmearCaret textareaRef={ref} />
      </div>
      <div className="flex justify-end gap-2 px-1 pb-1">
        <button onClick={() => setOpen(false)} className="px-3 py-1.5 rounded-lg text-xs"
          style={{ color: "var(--muted-foreground)" }}>
          Cancel
        </button>
        <button onClick={send} disabled={!text.trim()}
          className="px-4 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-40"
          style={{ backgroundColor: "var(--primary)", color: "var(--primary-foreground)" }}>
          Save reply
        </button>
      </div>
    </div>
      </div>
    </>,
    document.body,
  );
}

// Memoised: moving to the next note only changes the counter, so the slides
// themselves (every one loaded so far) must not re-render on each swipe.
const Slide = memo(function Slide({ item, onReply }: { item: RewindItem; onReply: (text: string, id: number) => void }) {
  const { idea } = item;
  const [when] = useState(() => fullDate(idea.timestamp));
  const [ago] = useState(() => agoLabel(idea.timestamp));
  const image = idea.media.find((m) => m.media_type === "image" || m.media_type === "sketch");
  const text = idea.content?.trim() ?? "";
  const size = text.length < 90 ? "text-[28px] md:text-[34px] leading-[1.25] font-semibold" :
    text.length < 280 ? "text-xl md:text-[23px] leading-snug font-medium" : "text-[16px] md:text-[17px] leading-relaxed";
  const [replies, setReplies] = useState(item.reply_count);

  return (
    <section className="h-full w-full snap-start snap-always flex flex-col md:justify-center px-5 md:px-0"
      // Off-screen slides skip layout and paint until they come near.
      style={{ contentVisibility: "auto", containIntrinsicSize: "auto 100vh", paddingTop: "max(76px, calc(var(--tt-top-inset) + 64px))", paddingBottom: "max(24px, env(safe-area-inset-bottom))" }}>
      {/* Phone: fills the screen. Desktop: a centred card (see .tt-rewind-card). */}
      <div className="tt-rewind-card w-full max-w-lg mx-auto flex-1 min-h-0 flex flex-col">
        <div className="flex items-center gap-2 mb-2">
          <span className={`text-[11px] font-semibold uppercase tracking-wider px-2 py-1 rounded-full ${item.reason ? "tt-thumb" : ""}`}
            style={{ backgroundColor: item.reason ? "var(--primary)" : "color-mix(in srgb, var(--foreground) 10%, transparent)",
                     color: item.reason ? "var(--primary-foreground)" : "var(--foreground)" }}>
            {item.reason || ago}
          </span>
          {replies > 0 && (
            <span className="flex items-center gap-1 text-[11px]" style={{ color: "var(--muted-foreground)" }}>
              <MessageCircle size={12} /> {replies} repl{replies === 1 ? "y" : "ies"}
            </span>
          )}
        </div>
        <p className="text-[12px] mb-5" style={{ color: "var(--muted-foreground)" }}>
          {when}
        </p>

        <div className="tt-rewind-note flex-1 min-h-0 overflow-y-auto overscroll-contain pr-1 -mr-1 tt-rewind-scroll flex flex-col">
          {/* my-auto: short notes sit in the middle, long ones scroll from the top */}
          <div className="my-auto py-2">
          {idea.prompt && (
            <PromptLine prompt={idea.prompt} className="text-[13px] italic mb-3" style={{ color: "var(--muted-foreground)" }} />
          )}
          {text && (
            <p className={`${size} whitespace-pre-wrap break-words`} style={{ color: "var(--foreground)" }}>{text}</p>
          )}
          {image && (
            <img src={thumbUrl(image.url, 1080)} alt="" loading="lazy" decoding="async"
              className="mt-5 w-full max-h-[48vh] object-cover rounded-2xl" />
          )}
          {!text && !image && (
            <div className="flex items-center gap-3 text-lg" style={{ color: "var(--muted-foreground)" }}>
              {idea.media_type === "audio" ? <><IconBadge icon={Mic} tone="rose" size={40} /> A voice memo</>
                : idea.media_type === "video" ? <><IconBadge icon={Video} tone="sky" size={40} /> A video</>
                : "Media note"}
            </div>
          )}
          {(idea.tags.length > 0 || idea.location_name) && (
            <div className="flex flex-wrap items-center gap-1.5 mt-4">
              {idea.tags.map((t) => (
                <span key={t.id} className="text-[11px] px-2 py-0.5 rounded-full"
                  style={{ backgroundColor: `${t.color}33`, color: t.color }}>
                  {t.name}
                </span>
              ))}
              {idea.location_name && (
                <span className="flex items-center gap-1 text-[11px]" style={{ color: "var(--muted-foreground)" }}>
                  <MapPin size={11} /> {idea.location_name}
                </span>
              )}
            </div>
          )}
          </div>
        </div>

        <div className="pt-4 space-y-2">
          <ReplyBox ideaId={idea.id} onSend={(t) => { onReply(t, idea.id); setReplies((n) => n + 1); }} />
          <Link href={`/ideas/${idea.id}`}
            className="flex items-center justify-center gap-1 text-[11px] min-h-11"
            style={{ color: "var(--muted-foreground)" }}>
            Open note <ArrowUpRight size={11} />
          </Link>
        </div>
      </div>
    </section>
  );
});

const RECENT_KEY = "tt-rewind-recent";
const RECENT_MAX = 300;

function recentRewind(): number[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
    return Array.isArray(v) ? v.filter((n) => Number.isInteger(n)) : [];
  } catch {
    return [];
  }
}

function rememberRewind(id: number) {
  try {
    const list = recentRewind().filter((n) => n !== id);
    list.push(id);
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(-RECENT_MAX)));
  } catch {
    /* storage unavailable */
  }
}

function clearRecentRewind() {
  try {
    localStorage.removeItem(RECENT_KEY);
  } catch {
    /* storage unavailable */
  }
}

export function Rewind({
  open,
  onClose,
  onReply,
  startId,
}: {
  open: boolean;
  onClose: () => void;
  onReply: (content: string, parentId: number) => void;
  /** Open on this note first (an unfinished reply being restored). */
  startId?: number | null;
}) {
  // The deck outlives this component, so Back from a note returns to the same card.
  const [items, setItems] = useState<RewindItem[]>(() => feedViewState.rewind.deck?.items ?? []);
  const [loading, setLoading] = useState(false);
  const [exhausted, setExhausted] = useState(() => feedViewState.rewind.deck?.exhausted ?? false);
  const [index, setIndex] = useState(() => feedViewState.rewind.deck?.index ?? 0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const loadingRef = useRef(false);

  const load = useCallback(async (first: boolean, seen: number[]) => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    try {
      let lead: RewindItem | null = null;
      if (first && startId) {
        try {
          const [idea, thread] = await Promise.all([fetchIdea(startId), fetchThread(startId)]);
          lead = { idea, reason: "Your unfinished reply", reply_count: thread.replies.length };
        } catch {
          /* note gone or offline: just shuffle */
        }
      }
      const skip = lead ? [...seen, lead.idea.id] : seen;
      // First batch also skips what you saw in recent sessions; if that leaves
      // nothing, start the cycle over.
      let res = await fetchRewind({ first, exclude: first ? [...recentRewind(), ...skip] : skip });
      if (first && res.items.length === 0) {
        clearRecentRewind();
        res = await fetchRewind({ first, exclude: skip });
      }
      setItems((prev) => (first ? (lead ? [lead, ...res.items] : res.items) : [...prev, ...res.items]));
      setExhausted(res.exhausted || res.items.length === 0);
    } catch {
      toast.error("Couldn't load Rewind");
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }, [startId]);

  // Fresh shuffle every time it opens, unless you're coming back to it.
  useEffect(() => {
    if (!open) {
      feedViewState.rewind.deck = null;
      return;
    }
    const deck = feedViewState.rewind.deck;
    if (deck && deck.items.length > 0) {
      requestAnimationFrame(() => {
        const el = scrollRef.current;
        if (el) el.scrollTop = deck.index * el.clientHeight;
      });
    } else {
      setItems([]);
      setIndex(0);
      setExhausted(false);
      void load(true, []);
    }
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = ""; };
  }, [open, load]);

  useEffect(() => {
    if (open && items.length > 0) feedViewState.rewind.deck = { items, index, exhausted };
  }, [open, items, index, exhausted]);

  // Remember what's been on screen so the next session shows other notes.
  useEffect(() => {
    const id = items[index]?.idea.id;
    if (open && id) rememberRewind(id);
  }, [open, index, items]);

  // A time capsule counts as read once it has been on screen.
  const seenCapsules = useRef(new Set<number>());
  useEffect(() => {
    const cid = items[index]?.capsule_id;
    if (!open || !cid || seenCapsules.current.has(cid)) return;
    seenCapsules.current.add(cid);
    markCapsuleSeen(cid).then(() => globalMutate("capsules")).catch(() => {});
  }, [open, index, items]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const i = Math.round(el.scrollTop / el.clientHeight);
    if (i === index) return; // most scroll events: nothing to do
    setIndex(i);
    haptics.tap();
    if (!exhausted && i >= items.length - 3) void load(false, items.map((it) => it.idea.id));
  };

  const onReplyRef = useRef(onReply);
  useEffect(() => { onReplyRef.current = onReply; }, [onReply]);
  const replyTo = useCallback((t: string, id: number) => {
    onReplyRef.current(t, id);
    haptics.success();
    toast.success("Reply saved, linked to that note");
  }, []);

  // Touch: hold and drag the reel, let go to move on or back.
  useReelDrag(scrollRef, open, ".tt-rewind-scroll");

  // One note per step, whatever the input: buttons, keys or a wheel/trackpad gesture.
  const step = useCallback((dir: 1 | -1) => {
    const el = scrollRef.current;
    if (!el) return;
    const i = Math.round(el.scrollTop / el.clientHeight) + dir;
    el.scrollTo({ top: Math.max(0, i) * el.clientHeight, behavior: "smooth" });
  }, []);

  // Desktop: ↑/↓, j/k and space page through; Esc closes.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (["ArrowDown", "j", " "].includes(e.key)) { e.preventDefault(); step(1); }
      else if (["ArrowUp", "k"].includes(e.key)) { e.preventDefault(); step(-1); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, step]);

  // Wheel and trackpad: a flick otherwise flies past several notes. Each
  // gesture moves exactly one, unless a long note can still scroll that way.
  useEffect(() => {
    const el = scrollRef.current;
    if (!open || !el) return;
    let lockedUntil = 0;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
      const inner = (e.target as Element).closest?.(".tt-rewind-scroll") as HTMLElement | null;
      if (inner && inner.scrollHeight > inner.clientHeight + 1) {
        const canDown = inner.scrollTop + inner.clientHeight < inner.scrollHeight - 1;
        const canUp = inner.scrollTop > 0;
        if ((e.deltaY > 0 && canDown) || (e.deltaY < 0 && canUp)) return; // let the note scroll
      }
      e.preventDefault();
      const now = performance.now();
      if (now < lockedUntil || Math.abs(e.deltaY) < 4) {
        if (now < lockedUntil) lockedUntil = now + 220; // still the same flick: keep it locked
        return;
      }
      lockedUntil = now + 650;
      step(e.deltaY > 0 ? 1 : -1);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [open, step]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[60] animate-in fade-in-0 duration-200"
      style={{ background: "radial-gradient(120% 80% at 50% 0%, color-mix(in srgb, var(--foreground) 7%, var(--background)) 0%, var(--background) 60%)" }}
      role="dialog" aria-modal="true" aria-label="Rewind">
      {/* Top bar */}
      <div className="tt-header absolute top-0 inset-x-0 z-10 flex items-center justify-between px-4 pointer-events-none"
        style={{ paddingTop: "max(14px, var(--tt-top-inset))", paddingBottom: 8 }}>
        <div className="pointer-events-auto">
          <h2 className="tt-title inline-block text-[15px] font-bold tracking-tight"
            style={{ background: "linear-gradient(135deg, var(--foreground), var(--foreground))", WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent" }}>
            Rewind
          </h2>
          <p className="text-[10px]" style={{ color: "var(--muted-foreground)" }}>
            <span className="md:hidden">swipe up · </span>{items.length > 0 ? `${Math.min(index + 1, items.length)} / ${exhausted ? items.length : "∞"}` : "…"}
          </p>
        </div>
        <button onClick={onClose} aria-label="Close Rewind"
          className="tt-key pointer-events-auto w-9 h-9 rounded-full flex items-center justify-center active:scale-90 transition-transform"
          style={{ backgroundColor: "color-mix(in srgb, var(--foreground) 10%, transparent)" }}>
          <X size={18} style={{ color: "var(--foreground)" }} />
        </button>
      </div>

      <div ref={scrollRef} onScroll={onScroll}
        className="h-full w-full overflow-y-scroll snap-y snap-mandatory overscroll-contain"
        style={{ scrollbarWidth: "none" }}>
        {items.map((item) => (
          <Slide key={item.idea.id} item={item} onReply={replyTo} />
        ))}
        {(loading || items.length === 0) && (
          <section className="h-full snap-start flex items-center justify-center">
            {loading ? <Loader2 className="animate-spin" style={{ color: "var(--muted-foreground)" }} /> :
              <p className="text-sm" style={{ color: "var(--muted-foreground)" }}>No old notes yet. Come back in a few days.</p>}
          </section>
        )}
        {exhausted && items.length > 0 && !loading && (
          <section className="h-full snap-start flex flex-col items-center justify-center gap-3 px-8 text-center">
            <p className="text-2xl font-semibold" style={{ color: "var(--foreground)" }}>You&apos;ve seen it all.</p>
            <p className="text-sm" style={{ color: "var(--muted-foreground)" }}>Every old note has passed by once. Write more and come back.</p>
          </section>
        )}
      </div>

      {/* Desktop controls beside the card */}
      <div className="hidden md:flex absolute right-8 top-1/2 -translate-y-1/2 z-10 flex-col items-center gap-3">
        <button onClick={() => step(-1)} disabled={index === 0} aria-label="Previous note"
          className="w-11 h-11 rounded-full flex items-center justify-center transition-colors disabled:opacity-25 hover:bg-white/20"
          style={{ backgroundColor: "color-mix(in srgb, var(--foreground) 10%, transparent)" }}>
          <ChevronUp size={20} style={{ color: "var(--foreground)" }} />
        </button>
        <span className="text-[11px] tabular-nums" style={{ color: "var(--muted-foreground)" }}>
          {items.length ? Math.min(index + 1, items.length) : 0}
        </span>
        <button onClick={() => step(1)} disabled={exhausted && index >= items.length} aria-label="Next note"
          className="w-11 h-11 rounded-full flex items-center justify-center transition-colors disabled:opacity-25 hover:bg-white/20"
          style={{ backgroundColor: "color-mix(in srgb, var(--foreground) 10%, transparent)" }}>
          <ChevronDown size={20} style={{ color: "var(--foreground)" }} />
        </button>
      </div>
      <p className="hidden md:block absolute bottom-4 inset-x-0 text-center text-[11px] pointer-events-none"
        style={{ color: "var(--muted-foreground)" }}>
        scroll or ↑ ↓ to browse · esc to close
      </p>
    </div>
  );
}
