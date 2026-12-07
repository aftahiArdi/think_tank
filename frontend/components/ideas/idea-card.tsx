"use client";

import { findLinks } from "@/lib/links";
import { PromptLine } from "@/components/ideas/prompt-line";
import { memo, useMemo, useState } from "react";
import Link from "next/link";
import { mutate as globalMutate } from "swr";
import { Star, Play, Mic, MessageCircle } from "lucide-react";
import type { Idea } from "@/lib/types";
import { GlowCard } from "@/components/ui/glow-card";
import { YouTubePreview, extractYouTubeVideoId } from "@/components/ui/youtube-preview";
import { ExternalLink } from "@/components/ui/external-link";
import { LinkPreview } from "@/components/ui/link-preview";
import { LocationPill } from "@/components/location/location-pill";
import { formatTime } from "@/lib/utils/dates";
import { haptics } from "@/lib/haptics";
import { thumbUrl, preloadImage } from "@/lib/utils/thumb";
import { FileCard, SongRow, noteTracks } from "@/components/music/attachments";
import { isVoiceMemo, musicPlaylistKey } from "@/lib/media";
import { PlaylistPreview } from "@/components/music/playlist-preview";

/** Songs on a card play straight from the feed, without opening the note. */
function CardSongs({ idea }: { idea: Idea }) {
  const songs = useMemo(() => noteTracks(idea), [idea]);
  if (songs.length === 0) return null;
  return <div className="space-y-1.5">{songs.map((t) => <SongRow key={t.src} track={t} queue={songs} compact />)}</div>;
}

interface IdeaCardProps {
  idea: Idea;
  onClick?: () => void;
  onStar?: (id: number, starred: boolean) => void;
  highlight?: string[];
}


// Referentially stable so IdeaCard's useMemo doesn't re-run every render when no
// highlight terms are passed.
const EMPTY_HIGHLIGHT: string[] = [];

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Wrap occurrences of any search term in a <mark>. Applied only to the plain-text
// segments linkify produces, so anchors are never split mid-href.
function highlightText(text: string, terms: string[], keyPrefix: string) {
  if (terms.length === 0) return [text];
  const pattern = new RegExp(`(${terms.map(escapeRegExp).join("|")})`, "gi");
  // String.split with a capturing group puts the matched delimiters at the odd
  // indices, so no second regex test is needed to identify them.
  return text.split(pattern).map((chunk, i) =>
    i % 2 === 1 ? (
      <mark
        key={`${keyPrefix}-${i}`}
        style={{
          backgroundColor: "var(--primary, #6366f1)33",
          color: "inherit",
          borderRadius: "2px",
        }}
      >
        {chunk}
      </mark>
    ) : (
      chunk
    )
  );
}

function linkify(text: string, terms: string[] = EMPTY_HIGHLIGHT) {
  const parts: React.ReactNode[] = [];
  let last = 0;
  for (const link of findLinks(text)) {
    if (link.start > last) {
      parts.push(...highlightText(text.slice(last, link.start), terms, `h${last}`));
    }
    parts.push(
      <ExternalLink key={link.start} href={link.href} inCard className="underline" style={{ color: "var(--primary, #6366f1)" }}>
        {link.text}
      </ExternalLink>
    );
    last = link.end;
  }
  if (last < text.length) {
    parts.push(...highlightText(text.slice(last), terms, `h${last}`));
  }
  return parts;
}

// No src until tap — prevents iOS Safari metadata probe requests from competing with image loads
function InlineVideo({ src }: { src: string }) {
  const [active, setActive] = useState(false);

  if (!active) {
    return (
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setActive(true); }}
        onPointerDown={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
        className="w-full rounded-lg flex items-center justify-center"
        style={{ height: 160, backgroundColor: "var(--muted)", border: "none", padding: 0, cursor: "pointer" }}
      >
        <div className="w-11 h-11 rounded-full flex items-center justify-center"
          style={{ backgroundColor: "rgba(0,0,0,0.45)" }}>
          <Play size={20} fill="white" strokeWidth={0} style={{ color: "white", marginLeft: 2 }} />
        </div>
      </button>
    );
  }

  return (
    <video
      src={src}
      controls
      playsInline
      autoPlay
      preload="metadata"
      className="w-full rounded-lg"
      style={{ maxHeight: 280, backgroundColor: "#000" }}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
    />
  );
}

export const IdeaCard = memo(function IdeaCard({
  idea,
  onClick,
  onStar,
  highlight = EMPTY_HIGHLIGHT,
}: IdeaCardProps) {
  const playlist = useMemo(() => musicPlaylistKey(idea.content), [idea.content]);
  const linkedContent = useMemo(
    () => linkify(idea.content, highlight),
    [idea.content, highlight]
  );

  const cardBody = (
    <div className="relative w-full text-left px-3.5 py-3">
      {/* Star button */}
      {onStar && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            haptics.tap();
            onStar(idea.id, !idea.starred);
          }}
          className="tap absolute top-2 right-2 w-7 h-7 flex items-center justify-center rounded-lg"
          style={{ color: idea.starred ? "#facc15" : "var(--muted-foreground)" }}
        >
          <Star
            size={15}
            fill={idea.starred ? "#facc15" : "none"}
            strokeWidth={idea.starred ? 0 : 1.5}
          />
        </button>
      )}

      {(idea.prompt || idea.parent_id) && (
        <PromptLine prompt={idea.prompt} className="text-[11.5px] italic mb-1 line-clamp-1"
          style={{ color: "var(--muted-foreground)", paddingRight: onStar ? "1.5rem" : 0 }} />
      )}
      {idea.content && (
        <p
          className="text-sm leading-relaxed mb-2"
          style={{ color: "var(--foreground)", paddingRight: onStar ? "1.5rem" : 0 }}
        >
          {linkedContent}
        </p>
      )}

      {/* Link preview — YouTube gets its own component, everything else gets a server-read preview (previews.py) */}
      {idea.content && (
        playlist ? <PlaylistPreview ideaId={idea.id} playlistKey={playlist} />
          : extractYouTubeVideoId(idea.content)
          ? <YouTubePreview content={idea.content} stopPropagation />
          : <LinkPreview content={idea.content} stopPropagation />
      )}

      {idea.has_media && idea.media.length > 0 && (
        <div className="mb-2 space-y-2">
          {idea.media.filter(m => m.media_type === "video").map((m) => (
            <InlineVideo key={m.id} src={m.url} />
          ))}
          <CardSongs idea={idea} />
          {idea.media.filter(m => m.media_type === "file").map((m) => (
            <FileCard key={m.id} media={m} compact />
          ))}
          {idea.media.filter(m => m.media_type !== "video" && m.media_type !== "file" && (m.media_type !== "audio" || isVoiceMemo(m))).length > 0 && (
            <div className="flex gap-2 overflow-x-auto">
              {idea.media.filter(m => m.media_type !== "video" && m.media_type !== "file" && (m.media_type !== "audio" || isVoiceMemo(m))).map((m) =>
                m.media_type === "audio" ? (
                  <div
                    key={m.id}
                    className="h-10 px-3 rounded-lg flex-shrink-0 flex items-center gap-2"
                    style={{ backgroundColor: "var(--muted)" }}
                  >
                    {m.cover
                      // eslint-disable-next-line @next/next/no-img-element
                      ? <img src={m.cover} alt="" className="w-6 h-6 rounded object-cover" />
                      : <Mic size={14} style={{ color: "var(--muted-foreground)" }} />}
                    <span className="text-xs" style={{ color: "var(--muted-foreground)" }}>Voice memo</span>
                  </div>
                ) : (
                  <img
                    key={m.id}
                    src={thumbUrl(m.url, 240)}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    className="w-20 h-20 rounded-lg object-cover flex-shrink-0"
                  />
                )
              )}
            </div>
          )}
        </div>
      )}

      {/* Optional-chained because the localStorage feed cache can still hold
          idea objects written before tags existed. */}
      {idea.tags?.length > 0 && (
        <div className="flex flex-wrap gap-1 mt-2">
          {idea.tags.map((tag) => (
            <span
              key={tag.id}
              className="px-1.5 py-0.5 rounded text-[10px] font-medium"
              // `22` is an alpha suffix on the hex colour — a ~13% tint that
              // stays quiet in both light and dark themes.
              style={{ backgroundColor: `${tag.color}22`, color: tag.color }}
            >
              {tag.name}
            </span>
          ))}
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <LocationPill
            latitude={idea.latitude}
            longitude={idea.longitude}
            locationName={idea.location_name}
            stopPropagation
          />
        </div>
        {!!idea.reply_count && (
          <span className="flex items-center gap-1 text-xs flex-shrink-0"
            style={{ color: "var(--muted-foreground)" }}>
            <MessageCircle size={12} /> {idea.reply_count} {idea.reply_count === 1 ? "reply" : "replies"}
          </span>
        )}
        <span
          className="text-xs flex-shrink-0"
          style={{ color: idea.sync === "rejected" ? "#ef4444" : "var(--muted-foreground)" }}
          title={idea.sync_error}
        >
          {idea.sync === "pending"
            ? `${formatTime(idea.timestamp)} · waiting to sync`
            : idea.sync === "rejected"
              ? "Not saved — tap to copy"
              : formatTime(idea.timestamp)}
        </span>
      </div>
    </div>
  );

  // Still in the offline outbox: there is no server row to open yet. A rejected
  // capture can be copied out so the text is never trapped.
  if (idea.sync) {
    return (
      <GlowCard
        onClick={
          idea.sync === "rejected"
            ? () => void navigator.clipboard?.writeText(idea.content).catch(() => {})
            : undefined
        }
      >
        {cardBody}
      </GlowCard>
    );
  }

  // Custom onClick (e.g. from SearchResults) — no prefetch needed
  if (onClick) {
    return <GlowCard onClick={onClick}>{cardBody}</GlowCard>;
  }

  // Seed the detail page's SWR cache with this idea so navigation hydrates instantly — no fetch.
  // Also start downloading the detail page's larger images during the tap, so
  // they're usually ready by the time the page renders.
  const primeCache = () => {
    globalMutate(`idea-${idea.id}`, idea, false);
    for (const m of idea.media) {
      if (m.media_type === "image" || m.media_type === "sketch") preloadImage(thumbUrl(m.url, 1080));
    }
  };

  // Default: wrap in Link so Next.js prefetches the route chunk when card enters viewport
  return (
    <Link
      href={`/ideas/${idea.id}`}
      prefetch
      onPointerDown={primeCache}
      onTouchStart={primeCache}
      style={{ display: "block", textDecoration: "none" }}
    >
      <GlowCard>{cardBody}</GlowCard>
    </Link>
  );
});
