"use client";

// The thread inside an idea: your own follow-ups, nested like a Reddit comment
// tree and drawn along a line running down from the idea. Each entry says how
// long after the thing it answers it was written, so you can see a thought
// develop. Replies go through the offline outbox like any capture, so they show up
// at once and survive no signal. ParentLink points back from a reply to the
// note it answers.

import Link from "next/link";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import useSWR from "swr";
import { ArrowUp, ArrowUpRight, ChevronDown, ChevronUp, CornerDownRight, CornerLeftUp, X } from "lucide-react";
import { fetchThread } from "@/lib/api";
import { enqueueReply } from "@/lib/capture-reply";
import { getCurrentUsername } from "@/lib/biometric";
import { haptics } from "@/lib/haptics";
import { patchFeedIdea } from "@/lib/hooks/use-ideas";
import { fetchFix } from "@/lib/hooks/use-location";
import {
  getOutbox,
  getServerOutbox,
  onCaptureSynced,
  subscribeOutbox,
} from "@/lib/outbox-store";
import { formatTime, nowTimestamp } from "@/lib/utils/dates";
import type { Idea } from "@/lib/types";

/** Past this depth replies stop indenting, so text never gets too narrow. */
const MAX_INDENT = 3;
const LINE = "color-mix(in srgb, var(--foreground) 20%, transparent)";
const MUTED = { color: "var(--muted-foreground)" };

const parse = (ts: string) => new Date(ts.replace(" ", "T"));
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const replies = (n: number) => `${n} ${n === 1 ? "reply" : "replies"}`;

/** "3 days later": the gap between an entry and what it answers. */
function gap(from: string, to: string) {
  const min = Math.floor((parse(to).getTime() - parse(from).getTime()) / 60_000);
  if (!(min >= 1)) return "Moments later";
  if (min < 60) return `${min} min later`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${plural(hours, "hour")} later`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${plural(days, "day")} later`;
  if (days < 365) return `${plural(Math.floor(days / 30), "month")} later`;
  return `${plural(Math.floor(days / 365), "year")} later`;
}

function shortWhen(ts: string) {
  const d = parse(ts);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  const day = d.toLocaleDateString("en-US", {
    month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }),
  });
  return `${day}, ${formatTime(ts)}`;
}

function when(ts: string) {
  const d = new Date(ts.replace(" ", "T"));
  const day = d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  return `${day} · ${formatTime(ts)}`;
}

interface Reply {
  key: string;
  /** Server id; null while the reply is still in the outbox. */
  id: number | null;
  parentId: number;
  content: string;
  timestamp: string;
  status?: "pending" | "rejected";
  error?: string;
}

type ThreadData = Awaited<ReturnType<typeof fetchThread>>;

function useThread(ideaId: number) {
  // A thread changes from other pages (replying or deleting on a reply's page),
  // so refetch every time it is shown, even inside the global deduping window.
  return useSWR(ideaId > 0 ? ["thread", ideaId] : null, () => fetchThread(ideaId), {
    revalidateOnMount: true,
    dedupingInterval: 0,
  });
}

export function ParentLink({ ideaId }: { ideaId: number }) {
  const { data } = useThread(ideaId);
  const parent = data?.parent;
  if (!parent) return null;
  return (
    <Link href={`/ideas/${parent.id}`} className="block px-4 py-3 rounded-2xl active:opacity-70"
      style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}>
      <p className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider mb-1"
        style={{ color: "var(--muted-foreground)" }}>
        <CornerLeftUp size={11} /> In reply to · {when(parent.timestamp)}
      </p>
      <p className="text-sm leading-relaxed line-clamp-3" style={{ color: "var(--foreground)" }}>
        {parent.content || "Media note"}
      </p>
    </Link>
  );
}

const draftKey = (parentId: number) => `tt-thread-draft:${getCurrentUsername() ?? "anon"}:${parentId}`;

function readDraft(parentId: number) {
  try {
    return localStorage.getItem(draftKey(parentId)) ?? "";
  } catch {
    return "";
  }
}

function writeDraft(parentId: number, text: string) {
  try {
    if (text.trim()) localStorage.setItem(draftKey(parentId), text);
    else localStorage.removeItem(draftKey(parentId));
  } catch {
    /* storage unavailable */
  }
}

function Composer({ parentId, placeholder, autoFocus, onDone }: {
  parentId: number;
  placeholder: string;
  autoFocus?: boolean;
  onDone?: () => void;
}) {
  const [text, setText] = useState(() => readDraft(parentId));
  const change = (t: string) => {
    setText(t);
    writeDraft(parentId, t);
  };
  const send = () => {
    if (!text.trim()) return;
    haptics.tap();
    enqueueReply({
      content: text.trim(),
      tags: [],
      capturedAt: nowTimestamp(),
      parentId,
      thread: true,
    });
    change("");
    onDone?.();
  };
  // Grows with the text. field-sizing does it exactly; the row estimate covers
  // browsers without it.
  const rows = Math.min(8, text.split("\n").length + Math.floor(text.length / 36));

  return (
    <div className="flex items-end gap-1 rounded-3xl pl-3 pr-1.5 py-1.5 focus-within:ring-2 focus-within:ring-[var(--ring)]"
      style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}>
      <textarea
        value={text}
        autoFocus={autoFocus}
        onFocus={() => void fetchFix()}
        onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); }
          if (e.key === "Escape") onDone?.();
        }}
        rows={rows}
        placeholder={placeholder}
        aria-label={placeholder}
        // 16px: anything smaller makes iOS zoom the page on focus.
        className="flex-1 min-w-0 resize-none bg-transparent py-1.5 text-base leading-6 outline-none [field-sizing:content] max-h-60"
        style={{ color: "var(--foreground)" }}
      />
      {onDone && (
        <button onClick={onDone} aria-label="Cancel reply"
          className="w-9 h-9 shrink-0 flex items-center justify-center rounded-full" style={MUTED}>
          <X size={16} />
        </button>
      )}
      <button onClick={send} disabled={!text.trim()} aria-label="Post"
        className="w-9 h-9 shrink-0 flex items-center justify-center rounded-full disabled:opacity-30 active:scale-95 transition-transform"
        style={{ backgroundColor: "var(--primary)", color: "var(--primary-foreground)" }}>
        <ArrowUp size={17} strokeWidth={2.5} />
      </button>
    </div>
  );
}

const ACTION = "flex items-center gap-1 min-h-9 px-2 rounded-lg text-xs font-medium active:opacity-60";

function Branch({ reply, since, tree, depth, last }: {
  reply: Reply;
  /** When the thing this answers was written. */
  since: string;
  tree: Map<number, Reply[]>;
  depth: number;
  last: boolean;
}) {
  const [collapsed, setCollapsed] = useState(false);
  // A saved draft reopens its box, so half-written replies aren't hidden.
  const [replying, setReplying] = useState(() => reply.id !== null && !!readDraft(reply.id));
  const children = reply.id === null ? [] : (tree.get(reply.id) ?? []);
  const below = countBelow(reply.id, tree);
  const toggle = () => { haptics.tap(); setCollapsed((v) => !v); };
  const open = children.length > 0 && !collapsed;

  return (
    <li className="relative pl-5">
      <span aria-hidden className="absolute left-0 top-[5px] w-[9px] h-[9px] rounded-full"
        style={collapsed
          ? { border: "2px solid var(--primary)" }
          : { backgroundColor: "var(--primary)" }} />
      {/* The line runs on to the next entry. Where there are replies under this
          one it is also a handle: tap it to fold them away. */}
      {children.length > 0 ? (
        <button onClick={toggle} tabIndex={-1} aria-hidden
          className="absolute -left-2.5 top-[18px] bottom-0 w-7 flex justify-center">
          <span className="w-0.5 h-full rounded-full" style={{ backgroundColor: LINE }} />
        </button>
      ) : !last && (
        <span aria-hidden className="absolute left-[3.5px] top-[18px] bottom-0 w-0.5 rounded-full"
          style={{ backgroundColor: LINE }} />
      )}

      <div className="pb-2">
        <div className="flex items-baseline justify-between gap-3 text-xs leading-[19px]" style={MUTED}>
          {reply.id !== null ? (
            <>
              <span className="font-semibold" style={{ color: "var(--foreground)" }}>
                {gap(since, reply.timestamp)}
              </span>
              <time dateTime={reply.timestamp.replace(" ", "T")}>{shortWhen(reply.timestamp)}</time>
            </>
          ) : (
            <span style={{ color: reply.status === "rejected" ? "#ef4444" : undefined }} title={reply.error}>
              {reply.status === "rejected" ? "Not saved. Copy the text to keep it." : "Waiting to sync"}
            </span>
          )}
        </div>
        <p className="text-[15px] leading-relaxed whitespace-pre-wrap break-words select-text mt-0.5"
          style={{ color: "var(--foreground)" }}>
          {reply.content || "Media note"}
        </p>
        {reply.id !== null && (
          <div className="flex items-center -ml-2">
            <button onClick={() => setReplying((v) => !v)} aria-expanded={replying} className={ACTION} style={MUTED}>
              <CornerDownRight size={14} /> Reply
            </button>
            <Link href={`/ideas/${reply.id}`} className={ACTION} style={MUTED}>
              <ArrowUpRight size={14} /> Open
            </Link>
            {open && (
              <button onClick={toggle} aria-expanded className={`${ACTION} ml-auto`} style={MUTED}>
                <ChevronUp size={14} /> Hide {replies(below)}
              </button>
            )}
          </div>
        )}
        {replying && reply.id !== null && (
          <div className="mb-1">
            <Composer parentId={reply.id} placeholder="Reply to this" autoFocus
              onDone={() => { setReplying(false); setCollapsed(false); }} />
          </div>
        )}
        {collapsed && (
          <button onClick={toggle} aria-expanded={false}
            className="flex items-center gap-1.5 min-h-9 px-3 rounded-full text-xs font-semibold"
            style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)", color: "var(--foreground)" }}>
            <ChevronDown size={14} /> Show {replies(below)}
          </button>
        )}
      </div>

      {open && (
        <ul className={depth < MAX_INDENT ? "" : "-ml-5"}>
          {children.map((c, i) => (
            <Branch key={c.key} reply={c} since={reply.timestamp} tree={tree} depth={depth + 1}
              last={i === children.length - 1} />
          ))}
        </ul>
      )}
    </li>
  );
}

function countBelow(id: number | null, tree: Map<number, Reply[]>): number {
  if (id === null) return 0;
  return (tree.get(id) ?? []).reduce((n, c) => n + 1 + countBelow(c.id, tree), 0);
}

export function IdeaThread({ ideaId, since }: {
  ideaId: number;
  /** When the idea itself was written. */
  since: string;
}) {
  const { data, mutate } = useThread(ideaId);
  const outbox = useSyncExternalStore(subscribeOutbox, getOutbox, getServerOutbox);

  // When a reply reaches the server, add it here in the same tick the outbox
  // drops its pending copy (no flicker), then refetch for the real row.
  useEffect(
    () =>
      onCaptureSynced((entry, savedId) => {
        const p = entry.payload;
        if (!p.thread) return;
        void mutate((cur?: ThreadData) => {
          if (!cur || cur.replies.some((r) => r.id === savedId)) return cur;
          if (p.parentId !== ideaId && !cur.replies.some((r) => r.id === p.parentId)) return cur;
          const saved = { id: savedId, parent_id: p.parentId, content: p.content, timestamp: p.capturedAt } as Idea;
          return { ...cur, replies: [...cur.replies, saved] };
        }, { revalidate: true });
      }),
    [ideaId, mutate],
  );

  const { tree, total } = useMemo(() => {
    const saved: Reply[] = (data?.replies ?? []).map((r) => ({
      key: `s${r.id}`, id: r.id, parentId: r.parent_id!, content: r.content, timestamp: r.timestamp,
    }));
    const inTree = new Set<number>([ideaId, ...saved.map((r) => r.id!)]);
    const waiting: Reply[] = outbox
      .filter((e) => e.payload.thread && inTree.has(e.payload.parentId!))
      .map((e) => ({
        key: e.clientId, id: null, parentId: e.payload.parentId!, content: e.payload.content,
        timestamp: e.payload.capturedAt,
        status: e.status === "rejected" ? "rejected" : "pending", error: e.error,
      }));
    const map = new Map<number, Reply[]>();
    for (const r of [...saved, ...waiting]) {
      const list = map.get(r.parentId);
      if (list) list.push(r);
      else map.set(r.parentId, [r]);
    }
    return { tree: map, total: saved.length + waiting.length };
  }, [data, outbox, ideaId]);

  // Keep the reply count on this idea's feed card right without refetching.
  useEffect(() => {
    if (data) void patchFeedIdea(ideaId, { reply_count: total });
  }, [data, total, ideaId]);

  // Warm up the GPS while the thread is on screen, so a fix is usually ready by
  // the time something is posted.
  useEffect(() => {
    void fetchFix();
  }, []);

  if (ideaId <= 0) return null;
  const top = tree.get(ideaId) ?? [];
  return (
    <section className="pt-1" aria-label="Thread">
      {total > 0 && (
        // On a card like the idea itself: picture themes would swallow bare text.
        <div className="tt-panel rounded-2xl px-4 pt-4 pb-1 mb-3"
          style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}>
          <h2 className="text-sm font-semibold mb-3" style={{ color: "var(--foreground)" }}>
            {replies(total)}
          </h2>
          <ul>
            {top.map((r, i) => (
              <Branch key={r.key} reply={r} since={since} tree={tree} depth={0} last={i === top.length - 1} />
            ))}
          </ul>
        </div>
      )}
      {/* At the end, where the next thought goes. */}
      <Composer key={ideaId} parentId={ideaId}
        placeholder={total > 0 ? "Add to this thread" : "Start a thread"} />
    </section>
  );
}
