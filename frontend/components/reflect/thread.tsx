"use client";

// Shown on an idea's page: the older note it replied to, and replies written to
// it later from Rewind. One small request, fetched after the page renders.

import Link from "next/link";
import useSWR from "swr";
import { CornerDownRight, CornerLeftUp } from "lucide-react";
import { fetchThread } from "@/lib/api";
import type { Idea } from "@/lib/types";

function when(ts: string) {
  const d = new Date(ts.replace(" ", "T"));
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function Row({ idea, label, icon }: { idea: Idea; label: string; icon: React.ReactNode }) {
  return (
    <Link href={`/ideas/${idea.id}`} className="block px-4 py-3 rounded-2xl active:opacity-70"
      style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}>
      <p className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider mb-1"
        style={{ color: "var(--muted-foreground)" }}>
        {icon} {label} · {when(idea.timestamp)}
      </p>
      <p className="text-sm leading-relaxed line-clamp-3" style={{ color: "var(--foreground)" }}>
        {idea.content || "Media note"}
      </p>
    </Link>
  );
}

export function IdeaThread({ ideaId }: { ideaId: number }) {
  const { data } = useSWR(ideaId > 0 ? ["thread", ideaId] : null, () => fetchThread(ideaId));
  if (!data || (!data.parent && data.replies.length === 0)) return null;
  return (
    <div className="space-y-2">
      {data.parent && (
        <Row idea={data.parent} label="Replying to past you" icon={<CornerLeftUp size={11} />} />
      )}
      {data.replies.map((r) => (
        <Row key={r.id} idea={r} label="You replied" icon={<CornerDownRight size={11} />} />
      ))}
    </div>
  );
}
