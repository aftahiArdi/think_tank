"use client";

import { use } from "react";
import Link from "next/link";
import useSWR from "swr";
import { BackButton } from "@/components/layout/back-button";
import { NoteSongs } from "@/components/music/attachments";
import { fetchIdea } from "@/lib/api";

export default function LibraryPlaylistPage({ params, searchParams }: {
  params: Promise<{ ideaId: string }>;
  searchParams: Promise<{ key?: string }>;
}) {
  const ideaId = Number(use(params).ideaId);
  const key = use(searchParams).key;
  const { data: idea, error } = useSWR(Number.isSafeInteger(ideaId) ? `idea-${ideaId}` : null, () => fetchIdea(ideaId));

  return (
    <main className="mx-auto min-h-screen max-w-2xl px-4 pb-28 sm:px-6"
      style={{ paddingTop: "calc(var(--tt-top-inset, 0px) + 12px)" }}>
      <header className="mb-4 flex items-center justify-between gap-3">
        <BackButton />
        {idea && <Link href={`/ideas/${idea.id}`} className="rounded-lg px-3 py-2 text-sm text-muted-foreground">Open note</Link>}
      </header>
      {idea && key ? <NoteSongs idea={idea} playlistKey={key} /> : (
        <p role="status" className="text-sm text-muted-foreground">
          {error || !key || !Number.isSafeInteger(ideaId) ? "Playlist unavailable." : "Loading playlist…"}
        </p>
      )}
    </main>
  );
}
