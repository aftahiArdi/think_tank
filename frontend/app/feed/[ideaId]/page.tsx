"use client";
import { trackView } from "@/lib/track-view";

import { goBack } from "@/lib/go-back";
import { use, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import { mutate as globalMutate } from "swr";
import { ArrowLeft, Star } from "lucide-react";
import { fetchFeedIdea, starFeedPost, unstarFeedPost } from "@/lib/api";
import { formatDate, formatTime } from "@/lib/utils/dates";
import { VoiceMemoPlayer } from "@/components/ui/voice-memo-player";
import { FileCard, SongRow, noteTracks } from "@/components/music/attachments";
import { isVoiceMemo, uniqueAttachments } from "@/lib/media";
import { YouTubePreview, extractYouTubeVideoId } from "@/components/ui/youtube-preview";
import { LinkPreview } from "@/components/ui/link-preview";
import { AvatarCircle } from "@/components/feed/avatar-circle";
import { Calendar, Clock } from "lucide-react";
import { toast } from "sonner";
import { thumbUrl } from "@/lib/utils/thumb";
import { StickerBoard } from "@/components/stickers/sticker-board";
import { LinkifiedText } from "@/components/ui/linkified-text";

export default function FeedIdeaPage({ params }: { params: Promise<{ ideaId: string }> }) {
  const { ideaId } = use(params);
  const id = Number(ideaId);
  useEffect(() => { trackView("post"); }, [id]);
  const router = useRouter();
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [starredOverride, setStarredOverride] = useState<boolean | null>(null);

  const { data: idea, isLoading } = useSWR(`feed-idea-${id}`, () => fetchFeedIdea(id));

  const isStarred = starredOverride ?? idea?.viewer_starred ?? false;
  const sharedMedia = uniqueAttachments(idea?.media ?? []);
  const sharedTracks = idea ? noteTracks({ id: idea.id, media: sharedMedia }) : [];

  const handleStarToggle = async () => {
    if (!idea) return;
    const next = !isStarred;
    setStarredOverride(next);
    try {
      if (next) {
        await starFeedPost(id);
      } else {
        await unstarFeedPost(id);
      }
      globalMutate("feed").catch(() => {});
      globalMutate("feed-starred").catch(() => {});
    } catch {
      setStarredOverride(!next);
      toast.error("Failed to update star.");
    }
  };

  return (
    <div className="min-h-screen overflow-x-clip" style={{ backgroundColor: "var(--background)", paddingBottom: "calc(env(safe-area-inset-bottom) + 48px)" }}>
      {/* Header */}
      <header
        className="sticky top-0 z-40 flex items-center justify-between px-4"
        style={{
          backgroundColor: "var(--background)",
          borderBottom: "1px solid var(--border)",
          paddingTop: "calc(var(--tt-top-inset) + 12px)",
          paddingBottom: 12,
        }}
      >
        <button
          onClick={() => goBack(router)}
          className="flex items-center gap-1.5 text-sm font-medium"
          style={{ color: "var(--muted-foreground)" }}
        >
          <ArrowLeft size={16} />
          Back
        </button>

        {idea && (
          <button
            onClick={handleStarToggle}
            className="w-8 h-8 rounded-lg flex items-center justify-center"
            style={{
              backgroundColor: "var(--card)",
              border: "1px solid var(--border)",
              color: isStarred ? "#facc15" : "var(--muted-foreground)",
            }}
          >
            <Star size={15} fill={isStarred ? "#facc15" : "none"} strokeWidth={isStarred ? 0 : 1.5} />
          </button>
        )}
      </header>

      {/* Loading */}
      {!idea && isLoading && (
        <div className="flex items-center justify-center pt-24" style={{ color: "var(--muted-foreground)" }}>
          Loading…
        </div>
      )}

      {idea && (
        <div className="relative max-w-lg md:max-w-2xl mx-auto px-4 pt-5 space-y-4">

          {/* Author card */}
          <div
            className="flex items-center gap-3 px-4 py-3 rounded-2xl"
            style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
          >
            <AvatarCircle username={idea.author.display_name || idea.author.username} avatarUrl={idea.author.avatar_url} size={40} />
            <div>
              <p className="text-sm font-semibold" style={{ color: "var(--foreground)" }}>{idea.author.display_name || idea.author.username}</p>
              <p className="text-xs" style={{ color: "var(--muted-foreground)" }}>Shared to feed</p>
            </div>
          </div>

          {/* Timestamp card */}
          <div
            className="flex items-center gap-4 px-4 py-3 rounded-2xl"
            style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
          >
            <div className="flex items-center gap-1.5" style={{ color: "var(--muted-foreground)" }}>
              <Calendar size={13} />
              <span className="text-xs font-medium">{formatDate(idea.timestamp)}</span>
            </div>
            <div className="w-px self-stretch" style={{ backgroundColor: "var(--border)" }} />
            <div className="flex items-center gap-1.5" style={{ color: "var(--muted-foreground)" }}>
              <Clock size={13} />
              <span className="text-xs">{formatTime(idea.timestamp)}</span>
            </div>
          </div>

          {/* Content card */}
          {idea.content && (
            <div
              data-sticker-anchor
              className="px-5 py-4 rounded-2xl"
              style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
            >
              <p className="text-base leading-relaxed select-text whitespace-pre-wrap"
                style={{ color: "var(--foreground)" }}>
                <LinkifiedText text={idea.content} />
              </p>
            </div>
          )}

          {/* Link preview */}
          {idea.content && (
            extractYouTubeVideoId(idea.content)
              ? <YouTubePreview content={idea.content} />
              : <LinkPreview content={idea.content} />
          )}

          {/* Media */}
          {idea.media.length > 0 && (
            <div data-sticker-anchor className="space-y-3">
              {sharedMedia.map((m) =>
                m.media_type === "video" ? (
                  <video
                    key={m.id}
                    src={m.url}
                    controls
                    className="w-full rounded-2xl"
                    style={{ backgroundColor: "var(--card)" }}
                  />
                ) : m.media_type === "audio" ? (
                  isVoiceMemo(m) ? <VoiceMemoPlayer key={m.id} src={m.url} />
                    : <SongRow key={m.id} media={m} track={sharedTracks.find((t) => t.src === m.url)!} queue={sharedTracks} />
                ) : m.media_type === "file" ? (
                  <FileCard key={m.id} media={m} />
                ) : (
                  <button
                    key={m.id}
                    onClick={() => setLightbox(m.url)}
                    className="block w-full overflow-hidden rounded-2xl"
                    style={{ border: "1px solid var(--border)" }}
                  >
                    <img
                      src={thumbUrl(m.url, 1080)}
                      alt=""
                      decoding="async"
                      className="w-full object-contain"
                      style={{
                        backgroundColor: m.media_type === "sketch" ? "#111" : "var(--card)",
                        maxHeight: "70vh",
                      }}
                    />
                  </button>
                )
              )}
            </div>
          )}

          {!idea.content && idea.media.length === 0 && (
            <div
              className="px-5 py-4 rounded-2xl"
              style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
            >
              <p className="text-sm italic" style={{ color: "var(--muted-foreground)" }}>Empty idea.</p>
            </div>
          )}

          <StickerBoard key={idea.id} ideaId={idea.id} />
        </div>
      )}

      {lightbox && (
        <div
          className="fixed inset-0 z-[200] flex items-center justify-center"
          style={{ backgroundColor: "rgba(0,0,0,0.92)" }}
          onClick={() => setLightbox(null)}
        >
          <img src={lightbox} alt="" className="max-w-full max-h-full object-contain p-4" />
        </div>
      )}
    </div>
  );
}
