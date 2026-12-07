"use client";
import { findLinks } from "@/lib/links";
import { trackView } from "@/lib/track-view";

import { PromptLine } from "@/components/ideas/prompt-line";
import { goBack } from "@/lib/go-back";
import { use, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import useSWR, { useSWRConfig } from "swr";
import { ArrowLeft, Trash2, Calendar, Clock, Copy, Check, Star, Share2, MapPin, Sticker, Link2 } from "lucide-react";
import { PublicLinkDialog } from "@/components/ideas/public-link-dialog";
import { fetchIdea, deleteIdea, starIdea, shareIdea, unshareIdea, setIdeaTags } from "@/lib/api";
import { TagChips } from "@/components/tags/tag-chips";
import { ShareConfirmSheet } from "@/components/feed/share-confirm-sheet";
import { getCurrentUsername } from "@/lib/biometric";
import { mutate as globalMutate } from "swr";
import { patchFeedIdea, removeFeedIdea } from "@/lib/hooks/use-ideas";
import { useSwipeBack } from "@/lib/hooks/use-swipe-back";
import { formatDate, formatTime } from "@/lib/utils/dates";
import type { Idea } from "@/lib/types";
import { VoiceMemoPlayer } from "@/components/ui/voice-memo-player";
import { CoverButton } from "@/components/music/cover-button";
import { YouTubePreview, extractYouTubeVideoId } from "@/components/ui/youtube-preview";
import { LinkPreview } from "@/components/ui/link-preview";
import { toast } from "sonner";
import { thumbUrl } from "@/lib/utils/thumb";
import { IdeaThread, ParentLink } from "@/components/reflect/thread";
import { FileCard, NoteSongs, SaveButton, saveItem } from "@/components/music/attachments";
import { isVoiceMemo, uniqueAttachments } from "@/lib/media";
import { StickerBoard } from "@/components/stickers/sticker-board";
import type { IdeaMedia } from "@/lib/types";

function SaveButtonOnImage({ m }: { m: IdeaMedia }) {
  return (
    <div style={{ color: "#fff" }} className="[&_button]:!text-white">
      <SaveButton items={[saveItem(m)]} compact />
    </div>
  );
}

function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
  } else {
    fallbackCopy(text);
  }
}

function fallbackCopy(text: string) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  document.execCommand("copy");
  document.body.removeChild(ta);
}

function linkify(text: string) {
  const parts: React.ReactNode[] = [];
  let last = 0;
  for (const link of findLinks(text)) {
    if (link.start > last) parts.push(text.slice(last, link.start));
    parts.push(
      <a key={link.start} href={link.href} target="_blank" rel="noopener noreferrer"
        className="underline break-all" style={{ color: "var(--primary)" }}>
        {link.text}
      </a>
    );
    last = link.end;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

export default function IdeaPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const ideaId = Number(id);
  useEffect(() => { trackView("note"); }, [ideaId]);
  const router = useRouter();
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [starring, setStarring] = useState(false);
  const [stickering, setStickering] = useState(false);
  const [shareSheetOpen, setShareSheetOpen] = useState(false);
  const [isSharedOverride, setIsSharedOverride] = useState<boolean | null>(null);
  const [tagOverride, setTagOverride] = useState<number[] | null>(null);
  const currentUsername = getCurrentUsername();

  // Read the feed cache NON-reactively as a hint — no subscription, no refetch of the full list.
  const { cache } = useSWRConfig();
  const feedHint = (cache.get("ideas")?.data as { ideas: Idea[] } | undefined)
    ?.ideas.find(i => i.id === ideaId);

  // Single-idea SWR — the card's onPointerDown seeds this cache, so in the happy path
  // `data` is already populated on first render and there's no network wait.
  const { data: fetched, isLoading } = useSWR(
    `idea-${ideaId}`,
    () => fetchIdea(ideaId),
    { fallbackData: feedHint }
  );

  const idea: Idea | undefined = fetched;

  // Derive isShared: use optimistic override when set, else fall back to idea data (no extra render needed)
  const isShared = isSharedOverride ?? idea?.is_shared ?? null;

  // Same override pattern for tags — the chip row fills on tap, before the PUT
  // resolves. Cleared back to null on failure so the server's set wins.
  const currentTagIds = tagOverride ?? (idea?.tags ?? []).map((t) => t.id);

  const handleStar = async () => {
    if (!idea || starring) return;
    setStarring(true);
    try {
      await starIdea(idea.id, !idea.starred);
      patchFeedIdea(idea.id, { starred: !idea.starred }).catch(() => {});
      globalMutate(`idea-${ideaId}`).catch(() => {});
    } catch {
      toast.error("Failed to update star.");
    } finally {
      setStarring(false);
    }
  };

  const handleDelete = async () => {
    if (!idea) return;
    setDeleting(true);
    try {
      await deleteIdea(idea.id);
      // Refetch too: deleting an idea can move its thread replies into the feed.
      removeFeedIdea(idea.id).then(() => globalMutate("ideas")).catch(() => {});
      goBack(router);
    } catch {
      toast.error("Failed to delete idea.");
      setDeleting(false);
    }
  };

  const handleShare = async () => {
    if (!idea) return;
    setIsSharedOverride(true);
    try {
      await shareIdea(idea.id);
      globalMutate("feed").catch(() => {});
    } catch {
      setIsSharedOverride(null);
      toast.error("Failed to share.");
    }
  };

  const handleUnshare = async () => {
    if (!idea) return;
    setIsSharedOverride(false);
    try {
      await unshareIdea(idea.id);
      globalMutate("feed").catch(() => {});
    } catch {
      setIsSharedOverride(null);
      toast.error("Failed to unshare.");
    }
  };

  // Drag from the left edge to go back, like a native iOS navigation stack.
  const swipeRef = useSwipeBack<HTMLDivElement>(() => goBack(router));
  const attachments = uniqueAttachments(idea?.media ?? []);

  return (
    <div ref={swipeRef} className="min-h-screen overflow-x-clip" style={{ backgroundColor: "var(--background)", paddingBottom: `calc(env(safe-area-inset-bottom) + ${stickering ? 240 : 48}px)` }}>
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
          <div className="flex items-center gap-2">
            <button
              onClick={() => setLinkOpen(true)}
              aria-label="Public link"
              title="Public link"
              className="w-8 h-8 rounded-lg flex items-center justify-center"
              style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)", color: "var(--muted-foreground)" }}
            >
              <Link2 size={15} />
            </button>
            <PublicLinkDialog ideaId={idea.id} open={linkOpen} onOpenChange={setLinkOpen} />
            <button
              onClick={() => setStickering((v) => !v)}
              aria-label="Stickers"
              aria-pressed={stickering}
              className="w-8 h-8 rounded-lg flex items-center justify-center"
              style={{
                backgroundColor: "var(--card)",
                border: "1px solid var(--border)",
                color: stickering ? "var(--primary)" : "var(--muted-foreground)",
              }}
            >
              <Sticker size={15} />
            </button>
            <button
              onClick={handleStar}
              disabled={starring}
              className="w-8 h-8 rounded-lg flex items-center justify-center disabled:opacity-40"
              style={{
                backgroundColor: "var(--card)",
                border: "1px solid var(--border)",
                color: idea.starred ? "#facc15" : "var(--muted-foreground)",
              }}
            >
              <Star
                size={15}
                fill={idea.starred ? "#facc15" : "none"}
                strokeWidth={idea.starred ? 0 : 1.5}
              />
            </button>
            <button
              onClick={() => setConfirmDelete(true)}
              disabled={deleting}
              className="w-8 h-8 rounded-lg flex items-center justify-center disabled:opacity-40"
              style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
            >
              <Trash2 size={15} style={{ color: "var(--destructive)" }} />
            </button>
          </div>
        )}
      </header>

      {/* Loading */}
      {!idea && isLoading && (
        <div className="flex items-center justify-center pt-24"
          style={{ color: "var(--muted-foreground)" }}>
          Loading…
        </div>
      )}

      {idea && (
        <div className="relative max-w-lg md:max-w-2xl mx-auto px-4 pt-5 space-y-4">

          {/* Timestamp card */}
          <div
            className="flex items-center gap-4 px-4 py-3 rounded-2xl"
            style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
          >
            <div className="flex items-center gap-1.5" style={{ color: "var(--muted-foreground)" }}>
              <Calendar size={13} />
              <span className="text-xs font-medium">{formatDate(idea.timestamp)}</span>
            </div>
            <div
              className="w-px self-stretch"
              style={{ backgroundColor: "var(--border)" }}
            />
            <div className="flex items-center gap-1.5" style={{ color: "var(--muted-foreground)" }}>
              <Clock size={13} />
              <span className="text-xs">{formatTime(idea.timestamp)}</span>
            </div>
          </div>

          <ParentLink ideaId={idea.id} />

          {/* Location card — opens Apple Maps */}
          {idea.latitude !== null && idea.longitude !== null && (
            <a
              href={`https://maps.apple.com/?ll=${idea.latitude},${idea.longitude}&q=${encodeURIComponent(idea.location_name ?? "Idea")}`}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-3 px-4 py-3 rounded-2xl active:opacity-70 transition-opacity"
              style={{
                backgroundColor: "var(--card)",
                border: "1px solid var(--border)",
                textDecoration: "none",
                opacity: idea.location_name ? 1 : 0.7,
              }}
            >
              <MapPin size={15} style={{ color: "var(--muted-foreground)", flexShrink: 0 }} />
              <span
                className="text-xs font-medium truncate"
                style={{ color: "var(--foreground)" }}
              >
                {idea.location_name ?? "Locating…"}
              </span>
            </a>
          )}

          {/* Content card */}
          {idea.content && (
            <div
              data-sticker-anchor
              className="px-5 py-4 rounded-2xl"
              style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
            >
              {idea.prompt && (
                <PromptLine prompt={idea.prompt} className="text-[13px] italic mb-2.5 pb-2.5"
                  style={{ color: "var(--muted-foreground)", borderBottom: "1px solid var(--border)" }} />
              )}
              <p className="text-base leading-relaxed select-text whitespace-pre-wrap"
                style={{ color: "var(--foreground)" }}>
                {linkify(idea.content)}
              </p>
              <button
                onClick={() => {
                  copyText(idea.content);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                }}
                className="flex items-center gap-1.5 mt-3 pt-3"
                style={{ borderTop: "1px solid var(--border)" }}
              >
                {copied
                  ? <Check size={13} style={{ color: "var(--foreground)" }} />
                  : <Copy size={13} style={{ color: "var(--muted-foreground)" }} />
                }
                <span className="text-[11px] font-medium" style={{ color: "var(--muted-foreground)" }}>
                  {copied ? "Copied" : "Copy text"}
                </span>
              </button>
            </div>
          )}

          {/* Tags */}
          <TagChips
            mode="select"
            value={currentTagIds}
            onChange={(ids) => {
              // Optimistic: the chip fills on tap. On failure the override is
              // dropped so the row falls back to the server's last known set.
              setTagOverride(ids);
              setIdeaTags(ideaId, ids)
                .then(async () => {
                  // Refresh this idea, then patch just its tags into the feed
                  // instead of refetching the whole list.
                  const fresh = await globalMutate<Idea>(`idea-${ideaId}`);
                  if (fresh) patchFeedIdea(ideaId, { tags: fresh.tags });
                })
                .catch(() => {
                  setTagOverride(null);
                  toast.error("Could not save tags.");
                });
            }}
          />

          {/* Link preview */}
          {idea.content && (
            extractYouTubeVideoId(idea.content)
              ? <YouTubePreview content={idea.content} />
              : <LinkPreview content={idea.content} />
          )}

          {attachments.length > 1 && (
            <div className="flex items-center justify-between gap-3 px-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--muted-foreground)" }}>
                {attachments.length} attachments
              </span>
              <SaveButton items={attachments.map(saveItem)} label="Save all" />
            </div>
          )}

          {/* Songs: downloads from YouTube Music / Spotify links, and uploaded tracks */}
          <NoteSongs idea={idea} editCovers />

          {/* Media */}
          {attachments.length > 0 && (
            <div data-sticker-anchor className="space-y-3">
              {attachments.map((m) =>
                m.media_type === "video" ? (
                  <div key={m.id} className="space-y-1.5">
                    <video
                      src={m.url}
                      controls
                      playsInline
                      preload="metadata"
                      className="w-full rounded-2xl"
                      style={{ backgroundColor: "var(--card)" }}
                    />
                    <div className="flex justify-end"><SaveButton items={[saveItem(m)]} compact /></div>
                  </div>
                ) : m.media_type === "audio" ? (
                  isVoiceMemo(m) ? (
                    <div key={m.id} className="space-y-1.5">
                      <VoiceMemoPlayer src={m.url} cover={m.cover} />
                      <div className="flex justify-end gap-1.5">
                        <CoverButton mediaId={m.id} ideaId={idea.id} hasCover={Boolean(m.cover)} />
                        <SaveButton items={[saveItem(m)]} compact />
                      </div>
                    </div>
                  ) : null /* songs are listed above */
                ) : m.media_type === "file" ? (
                  <FileCard key={m.id} media={m} />
                ) : (
                  <div key={m.id} className="relative">
                    <button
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
                    {/* The original, not the resized copy on screen */}
                    <div className="absolute top-2 right-2 rounded-lg" style={{ backdropFilter: "blur(10px)", WebkitBackdropFilter: "blur(10px)", backgroundColor: "rgba(0,0,0,0.35)" }}>
                      <SaveButtonOnImage m={m} />
                    </div>
                  </div>
                )
              )}
            </div>
          )}

          {!idea.content && idea.media.length === 0 && (
            <div
              className="px-5 py-4 rounded-2xl"
              style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
            >
              <p className="text-sm italic" style={{ color: "var(--muted-foreground)" }}>
                Empty idea.
              </p>
            </div>
          )}

          <IdeaThread ideaId={idea.id} since={idea.timestamp} />

          {/* Share to feed — only shown for own ideas */}
          {idea.owner_username === currentUsername && isShared !== null && (
            <div>
              {isShared ? (
                <button
                  onClick={handleUnshare}
                  className="w-full py-3 rounded-2xl text-sm font-medium flex items-center justify-center gap-2"
                  style={{
                    backgroundColor: "var(--card)",
                    border: "1px solid var(--border)",
                    color: "var(--muted-foreground)",
                  }}
                >
                  <Share2 size={15} />
                  Shared to feed · Remove
                </button>
              ) : (
                <button
                  onClick={() => setShareSheetOpen(true)}
                  className="w-full py-3 rounded-2xl text-sm font-semibold flex items-center justify-center gap-2"
                  style={{
                    backgroundColor: "var(--card)",
                    border: "1px solid var(--border)",
                    color: "var(--foreground)",
                  }}
                >
                  <Share2 size={15} />
                  Share to feed
                </button>
              )}
            </div>
          )}

          <StickerBoard key={idea.id} ideaId={idea.id} editing={stickering} onDone={() => setStickering(false)} />
        </div>
      )}

      {/* Delete confirmation */}
      {confirmDelete && (
        <div
          className="fixed inset-0 z-[100] flex items-end justify-center"
          style={{ backgroundColor: "rgba(0,0,0,0.5)" }}
          onClick={() => setConfirmDelete(false)}
        >
          <div
            className="w-full max-w-sm mx-4 rounded-2xl overflow-hidden"
            style={{
              backgroundColor: "var(--card)",
              marginBottom: "max(24px, env(safe-area-inset-bottom))",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 text-center" style={{ borderBottom: "1px solid var(--border)" }}>
              <p className="text-sm font-semibold mb-1" style={{ color: "var(--foreground)" }}>
                Delete this idea?
              </p>
              <p className="text-xs" style={{ color: "var(--muted-foreground)" }}>
                This can&apos;t be undone. Replies in its thread are kept.
              </p>
            </div>
            <button
              onClick={handleDelete}
              disabled={deleting}
              className="w-full py-3.5 text-sm font-semibold disabled:opacity-40"
              style={{ color: "var(--destructive)", borderBottom: "1px solid var(--border)" }}
            >
              {deleting ? "Deleting..." : "Delete"}
            </button>
            <button
              onClick={() => setConfirmDelete(false)}
              className="w-full py-3.5 text-sm font-medium"
              style={{ color: "var(--muted-foreground)" }}
            >
              Cancel
            </button>
          </div>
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

      <ShareConfirmSheet
        open={shareSheetOpen}
        onClose={() => setShareSheetOpen(false)}
        onConfirm={handleShare}
        content={idea?.content ?? ""}
      />
    </div>
  );
}
