"use client";
import { trackView } from "@/lib/track-view";

import { goBack } from "@/lib/go-back";
import { use, useEffect } from "react";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import { ArrowLeft } from "lucide-react";
import { fetchIdeasByDate } from "@/lib/api";
import { IdeaCard } from "@/components/ideas/idea-card";
import type { Idea, IdeaMedia } from "@/lib/types";
import { formatDate } from "@/lib/utils/dates";
import { Skeleton } from "@/components/ui/skeleton";
import { VoiceMemoPlayer } from "@/components/ui/voice-memo-player";
import { thumbUrl } from "@/lib/utils/thumb";

interface DayStats {
  total: number;
  text: number;
  image: number;
  sketch: number;
  video: number;
  audio: number;
  starred: number;
}

function computeDayStats(ideas: Idea[]): DayStats {
  const s: DayStats = { total: ideas.length, text: 0, image: 0, sketch: 0, video: 0, audio: 0, starred: 0 };
  for (const i of ideas) {
    if (i.starred) s.starred++;
    if (i.media_type === "mixed") {
      for (const m of i.media) {
        if (m.media_type === "image") s.image++;
        else if (m.media_type === "sketch") s.sketch++;
        else if (m.media_type === "video") s.video++;
        else if (m.media_type === "audio") s.audio++;
      }
    } else if (i.media_type === "text") {
      s.text++;
    } else if (i.media_type !== "file") { // documents have no tile here
      s[i.media_type]++;
    }
  }
  return s;
}

function StatTile({ label, value }: { label: string; value: number }) {
  return (
    <div
      className="flex flex-col items-center justify-center py-3 rounded-xl"
      style={{
        backgroundColor: "var(--card)",
        border: "1px solid var(--border)",
      }}
    >
      <span className="text-xl font-bold tabular-nums" style={{ color: "var(--foreground)" }}>
        {value}
      </span>
      <span className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: "var(--muted-foreground)" }}>
        {label}
      </span>
    </div>
  );
}

function MediaGrid({ items }: { items: IdeaMedia[] }) {
  if (items.length === 0) return null;
  return (
    <div className="grid grid-cols-3 gap-1.5">
      {items.map((m) => (
        <div
          key={m.id}
          className="relative aspect-square rounded-lg overflow-hidden"
          style={{ backgroundColor: "var(--muted)" }}
        >
          {m.media_type === "video" ? (
            <>
              <video src={m.url} preload="metadata" muted playsInline className="w-full h-full object-cover" />
              <div
                className="absolute inset-0 flex items-center justify-center pointer-events-none"
                style={{ backgroundColor: "rgba(0,0,0,0.25)" }}
              >
                <div
                  className="w-9 h-9 rounded-full flex items-center justify-center"
                  style={{ backgroundColor: "rgba(255,255,255,0.9)" }}
                >
                  <div
                    style={{
                      width: 0,
                      height: 0,
                      borderLeft: "10px solid #000",
                      borderTop: "6px solid transparent",
                      borderBottom: "6px solid transparent",
                      marginLeft: 2,
                    }}
                  />
                </div>
              </div>
            </>
          ) : (
            <img src={thumbUrl(m.url, 1080)} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
          )}
        </div>
      ))}
    </div>
  );
}

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <h2
      className="text-[11px] font-bold uppercase tracking-widest mb-2"
      style={{ color: "var(--muted-foreground)" }}
    >
      {children}
    </h2>
  );
}

export default function RecapDayPage({ params }: { params: Promise<{ date: string }> }) {
  const { date } = use(params);
  useEffect(() => { trackView("day"); }, [date]);
  const router = useRouter();

  const { data: ideasData, isLoading: ideasLoading } = useSWR(
    ["ideas-by-date", date],
    () => fetchIdeasByDate(date),
  );

  const ideas = ideasData?.ideas ?? [];
  const stats = computeDayStats(ideas);

  const allMedia: IdeaMedia[] = ideas.flatMap((i) => i.media);
  const images = allMedia.filter((m) => m.media_type === "image");
  const sketches = allMedia.filter((m) => m.media_type === "sketch");
  const videos = allMedia.filter((m) => m.media_type === "video");
  const audios = allMedia.filter((m) => m.media_type === "audio");

  return (
    <div
      className="min-h-screen"
      style={{
        backgroundColor: "var(--background)",
        paddingBottom: "calc(env(safe-area-inset-bottom) + 40px)",
      }}
    >
      <header
        className="flex items-center justify-between px-4 sticky top-0 z-40"
        style={{
          backgroundColor: "var(--background)",
          paddingTop: "calc(var(--tt-top-inset) + 12px)",
          paddingBottom: 12,
        }}
      >
        <button
          onClick={() => goBack(router)}
          aria-label="Back"
          className="w-8 h-8 rounded-lg flex items-center justify-center"
          style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
        >
          <ArrowLeft size={16} style={{ color: "var(--muted-foreground)" }} />
        </button>
        <h1 className="text-sm font-semibold" style={{ color: "var(--foreground)" }}>
          {formatDate(`${date} 00:00:00`)}
        </h1>
        <div className="w-8 h-8" />
      </header>

      <main className="px-4 pt-2 max-w-lg md:max-w-2xl mx-auto space-y-5">
        <div>
          <SectionHeading>Stats</SectionHeading>
          <div className="grid grid-cols-4 gap-2">
            <StatTile label="Total" value={stats.total} />
            <StatTile label="Text" value={stats.text} />
            <StatTile label="Photos" value={stats.image} />
            <StatTile label="Sketches" value={stats.sketch} />
            <StatTile label="Videos" value={stats.video} />
            <StatTile label="Voice" value={stats.audio} />
            <StatTile label="Starred" value={stats.starred} />
          </div>
        </div>

        {ideasLoading && <Skeleton className="h-32 w-full rounded-xl" />}

        {images.length > 0 && (
          <div>
            <SectionHeading>Photos · {images.length}</SectionHeading>
            <MediaGrid items={images} />
          </div>
        )}

        {sketches.length > 0 && (
          <div>
            <SectionHeading>Sketches · {sketches.length}</SectionHeading>
            <MediaGrid items={sketches} />
          </div>
        )}

        {videos.length > 0 && (
          <div>
            <SectionHeading>Videos · {videos.length}</SectionHeading>
            <MediaGrid items={videos} />
          </div>
        )}

        {audios.length > 0 && (
          <div>
            <SectionHeading>Voice memos · {audios.length}</SectionHeading>
            <div className="space-y-2">
              {audios.map((m) => (
                <VoiceMemoPlayer key={m.id} src={m.url} cover={m.cover} />
              ))}
            </div>
          </div>
        )}

        {ideas.length > 0 && (
          <div>
            <SectionHeading>Notes · {ideas.length}</SectionHeading>
            <div className="space-y-2">
              {ideas.map((idea) => <IdeaCard key={idea.id} idea={idea} />)}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
