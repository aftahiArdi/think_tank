"use client";

import { useEffect, useRef, useState } from "react";
import useSWR, { mutate as globalMutate } from "swr";
import {
  Download, FileText, FileArchive, FileSpreadsheet, Presentation, File as FileIcon,
  Pause, Play, Check, AlertCircle, Music2,
} from "lucide-react";
import { toast } from "sonner";
import type { IdeaMedia } from "@/lib/types";
import { coverUrl, displayName, fileExtension, formatBytes, musicKeys, trackInfo } from "@/lib/media";
import { downloadMusic, fetchMusic, type MusicFormat, type MusicTrack } from "@/lib/api";
import { play, pause, usePlayer, type Track } from "@/lib/player";
import { downloadFiles, saveToDevice, type SaveItem, type TransferProgress } from "@/lib/save-to-device";
import { getCurrentUsername } from "@/lib/biometric";
import { patchFeedIdea } from "@/lib/hooks/use-ideas";
import { haptics } from "@/lib/haptics";
import { Artwork } from "./player-bar";
import { DownloadProgress } from "./download-progress";
import type { Idea } from "@/lib/types";

// --- Save to device ---

export function SaveButton({ items, label = "Save", compact = false }: { items: SaveItem[]; label?: string; compact?: boolean }) {
  const [state, setState] = useState<"idle" | "busy" | "saving" | "again" | "done">("idle");
  const [progress, setProgress] = useState<TransferProgress>({ received: 0, total: null });
  const active = useRef<AbortController | null>(null);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const prepared = useRef<{ files: File[]; user: string | null; key: string } | null>(null);
  const itemKey = JSON.stringify(items.map(item => item.url));
  useEffect(() => () => {
    active.current?.abort();
    prepared.current = null;
    clearTimeout(savedTimer.current);
  }, [itemKey]);

  const onClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (active.current || items.length === 0) return;
    clearTimeout(savedTimer.current);
    haptics.tap();
    const user = getCurrentUsername();
    const retry = prepared.current;
    const controller = new AbortController();
    active.current = controller;
    prepared.current = null;
    try {
      let files = retry && retry.user === user && retry.key === itemKey ? retry.files : null;
      if (!files) {
        setState("busy");
        files = await downloadFiles(items, setProgress, controller.signal);
      }
      if (controller.signal.aborted || getCurrentUsername() !== user) {
        setState("idle");
        return;
      }
      setState("saving");
      const r = await saveToDevice(files);
      if (controller.signal.aborted) return;
      if (r === "retry") {
        prepared.current = { files, user, key: itemKey };
        setState("again");
      } else if (r === "saved") {
        setState("done");
        savedTimer.current = setTimeout(() => setState("idle"), 1600);
      } else {
        setState("idle");
      }
    } catch (err) {
      setState("idle");
      if (!controller.signal.aborted) toast.error(err instanceof Error ? err.message : "Couldn't save");
    } finally {
      controller.abort();
      active.current = null;
    }
  };
  const working = state === "busy" || state === "saving";
  const percent = progress.total ? Math.min(99, Math.floor(progress.received / progress.total * 100)) : null;
  const text = state === "busy" ? (percent === null ? (progress.received > 0 ? formatBytes(progress.received) : "Downloading…") : `${percent}%`)
    : state === "saving" ? "Saving…" : state === "again" ? "Tap again to save" : state === "done" ? "Saved" : label;
  return (
    <div className="z-[1] flex shrink-0 flex-col gap-1">
      <button onClick={onClick} aria-label={working || state === "again" || state === "done" ? text : label} disabled={working}
        className={`tap flex items-center justify-center gap-1.5 rounded-lg font-medium transition-colors ${compact ? "text-[11px] px-2 py-1" : "text-xs px-2.5 py-1.5"}`}
        style={{
          color: state === "again" ? "var(--primary-foreground)" : "var(--foreground)",
          backgroundColor: state === "again" ? "var(--primary)" : "color-mix(in srgb, var(--foreground) 8%, transparent)",
        }}>
        {state === "done" ? <Check size={13} /> : <Download size={13} />}
        {text}
      </button>
      {working && <DownloadProgress label={`${label} download progress`} value={state === "saving" ? 100 : percent} />}
    </div>
  );
}

export const saveItem = (m: IdeaMedia): SaveItem => ({ url: m.url, filename: m.filename, size: m.file_size });

// --- Documents ---

function DocIcon({ ext, size }: { ext: string; size: number }) {
  if (["zip", "7z"].includes(ext)) return <FileArchive size={size} />;
  if (["csv", "tsv", "xls", "xlsx", "ods", "numbers"].includes(ext)) return <FileSpreadsheet size={size} />;
  if (["ppt", "pptx", "odp", "key"].includes(ext)) return <Presentation size={size} />;
  if (["pdf", "md", "markdown", "txt", "rtf", "doc", "docx", "odt", "pages", "epub", "json"].includes(ext)) return <FileText size={size} />;
  return <FileIcon size={size} />;
}

/** A document attachment. Never opened inside the app: Save hands it to the
 *  phone (Files, or another app), and the server only serves it as a download. */
export function FileCard({ media, compact = false }: { media: IdeaMedia; compact?: boolean }) {
  const ext = fileExtension(media.filename);
  return (
    <div className={`flex items-center gap-3 rounded-xl ${compact ? "px-2.5 py-2" : "px-3.5 py-3"}`}
      style={{ backgroundColor: compact ? "var(--muted)" : "var(--card)", border: compact ? "none" : "1px solid var(--border)" }}
      onClick={(e) => e.stopPropagation()}>
      <div className={`${compact ? "w-8 h-8" : "w-10 h-10"} rounded-lg flex items-center justify-center flex-shrink-0`}
        style={{ backgroundColor: "color-mix(in srgb, var(--foreground) 8%, transparent)", color: "var(--foreground)" }}>
        <DocIcon ext={ext} size={compact ? 16 : 19} />
      </div>
      <div className="min-w-0 flex-1">
        <p className={`${compact ? "text-xs" : "text-sm"} font-medium truncate`} style={{ color: "var(--foreground)" }}>
          {displayName(media.filename)}
        </p>
        <p className="text-[11px] uppercase tracking-wide" style={{ color: "var(--muted-foreground)" }}>
          {ext || "file"} · {formatBytes(media.file_size)}
        </p>
      </div>
      <SaveButton items={[saveItem(media)]} compact={compact} />
    </div>
  );
}

// --- Songs ---

/** Songs in a note (not voice memos), ready for the player and its queue. */
export function noteTracks(idea: Pick<Idea, "id" | "media">, details?: MusicTrack[]): Track[] {
  return idea.media
    .filter((m) => m.media_type === "audio" && !/(^|\/)\d+_voice-memo\./.test(m.filename))
    .map((m) => {
      const info = trackInfo(m.filename);
      const d = info.key ? details?.find((t) => t.key === info.key && t.format === fileExtension(m.filename)) : undefined;
      return {
        src: m.url,
        title: d?.title || info.title,
        artist: d?.artist || info.artist,
        // Downloaded songs: the server's copy of the cover (404s to the title tile
        // until it has one). Uploads have none.
        artwork: d?.artwork || (info.key ? coverUrl(m.filename) : null),
        palette: d?.palette ?? null,
        ideaId: idea.id,
      };
    });
}

function Equalizer() {
  return (
    <span className="tt-eq flex items-end gap-[2px] h-3.5" aria-hidden>
      <span /><span /><span />
    </span>
  );
}

/** One song in a note: tap anywhere to play it in the app-wide player. With
 *  `onOpen`, tapping the row plays and then opens something (the song's note),
 *  and the round button alone plays or pauses. */
export function SongRow({ track, queue, media, compact = false, onOpen }: {
  track: Track; queue: Track[]; media?: IdeaMedia; compact?: boolean; onOpen?: (track: Track) => void;
}) {
  const p = usePlayer();
  const current = p.track?.src === track.src;
  const playing = current && p.playing;
  const toggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    haptics.tap();
    if (playing) pause();
    else play(track, queue);
  };
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={(e) => {
        if (!onOpen) return toggle(e);
        e.stopPropagation();
        e.preventDefault();
        haptics.tap();
        if (!playing) play(track, queue); // in the tap itself: iOS requires it
        onOpen(track);
      }}
      onPointerDown={(e) => e.stopPropagation()}
      className={`tap flex items-center gap-3 rounded-xl cursor-pointer transition-colors ${compact ? "p-1.5 pr-2.5" : "p-2 pr-3"}`}
      style={{
        backgroundColor: current ? "color-mix(in srgb, var(--foreground) 10%, var(--card))" : compact ? "var(--muted)" : "var(--card)",
        border: compact ? "none" : "1px solid var(--border)",
      }}
    >
      <div className="relative">
        <Artwork track={track} size={compact ? 38 : 52} radius={compact ? 8 : 10} />
        <span className="absolute inset-0 flex items-center justify-center rounded-[inherit]"
          style={{ backgroundColor: "rgba(0,0,0,0.35)", color: "#fff", borderRadius: compact ? 8 : 10, opacity: current ? 1 : 0, transition: "opacity 0.2s" }}>
          {playing ? <Equalizer /> : <Play size={compact ? 14 : 18} fill="currentColor" strokeWidth={0} />}
        </span>
      </div>
      <div className="min-w-0 flex-1">
        <p className={`${compact ? "text-xs" : "text-sm"} font-semibold truncate`} style={{ color: "var(--foreground)" }}>{track.title}</p>
        <p className="text-[11px] truncate" style={{ color: "var(--muted-foreground)" }}>
          {track.artist || "Audio"}{media && trackInfo(media.filename).key ? ` · ${fileExtension(media.filename).toUpperCase()}` : ""}{!compact && media ? ` · ${formatBytes(media.file_size)}` : ""}
        </p>
      </div>
      {!compact && media && <SaveButton items={[saveItem(media)]} compact />}
      <span {...(onOpen ? { role: "button", "aria-label": `${playing ? "Pause" : "Play"} ${track.title}`, onClick: toggle } : {})}
        className={`${onOpen ? "tap z-[1] " : ""}${compact ? "w-8 h-8" : "w-9 h-9"} rounded-full flex items-center justify-center flex-shrink-0`}
        style={{ backgroundColor: "var(--foreground)", color: "var(--background)" }}>
        {playing ? <Pause size={compact ? 13 : 15} fill="currentColor" strokeWidth={0} />
          : <Play size={compact ? 13 : 15} fill="currentColor" strokeWidth={0} style={{ marginLeft: 1.5 }} />}
      </span>
    </div>
  );
}

const SOURCE_LABEL = { yt: "YouTube", sp: "Spotify" } as const;
// Server message for a song over 500 MB: trying again would not help.
const isTooLarge = (error?: string | null) => !!error && error.includes("500 MB");

/** Download buttons for the song links in a note, then its songs, ready to play. */
export function NoteSongs({ idea, onOpenSong }: { idea: Idea; onOpenSong?: (track: Track) => void }) {
  const [selected, setSelected] = useState<Partial<Record<string, MusicFormat>>>({});
  const hasLinks = musicKeys(idea.content).length > 0;
  const { data, mutate } = useSWR(hasLinks ? `music-${idea.id}` : null, () => fetchMusic(idea.id), {
    // The app-wide 10s dedupe would skip most updates during the transfer.
    dedupingInterval: 500,
    // Poll only while something is downloading (start() marks it so at once).
    refreshInterval: (latest) => (latest?.tracks.some((t) => t.status === "downloading") ? 700 : 0),
  });
  const tracks = data?.tracks ?? [];
  const readyCount = tracks.filter((t) => t.status === "ready").length;

  // When a download lands, refresh the note so the song appears as an attachment.
  const seenReady = useRef<number | null>(null);
  useEffect(() => {
    if (!data) return;
    if (seenReady.current !== null && readyCount > seenReady.current) {
      haptics.success();
      globalMutate<Idea>(`idea-${idea.id}`).then((fresh) => {
        if (fresh) patchFeedIdea(idea.id, { media: fresh.media, media_type: fresh.media_type, has_media: fresh.has_media });
      }).catch(() => {});
    }
    seenReady.current = readyCount;
  }, [readyCount, data, idea.id]);

  const songs = noteTracks(idea, tracks);
  const songMedia = idea.media.filter((m) => m.media_type === "audio" && !/(^|\/)\d+_voice-memo\./.test(m.filename));
  const pending = data?.enabled ? musicKeys(idea.content).flatMap((key) => {
    const choices = tracks.filter((t) => t.key === key && t.status !== "ready");
    const active = choices.find((t) => t.status === "downloading");
    const track = active ?? choices.find((t) => t.format === selected[key]) ?? choices[0];
    return track ? [{ track, choices }] : [];
  }) : [];

  const start = async (key: string, format: MusicFormat) => {
    haptics.tap();
    await mutate((cur) => cur && {
      ...cur, tracks: cur.tracks.map((t) => (t.key === key && t.format === format ? { ...t, status: "downloading", phase: "finding", progress: 0, error: undefined } : t)),
    }, { revalidate: false });
    try {
      await downloadMusic(idea.id, key, format);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't start the download");
    }
    void mutate();
  };

  if (songs.length === 0 && pending.length === 0) return null;
  return (
    <div className="space-y-2">
      {songs.map((t, i) => <SongRow onOpen={onOpenSong} key={t.src} track={t} queue={songs} media={songMedia[i]} />)}
      {pending.map(({ track: t, choices }) => {
        const downloading = t.status === "downloading";
        const phase = t.phase ?? (t.progress > 0 ? "transferring" : "finding");
        const percent = phase === "transferring" && t.progress > 0 ? Math.min(99, Math.round(t.progress * 100)) : null;
        const source = SOURCE_LABEL[t.source];
        const formatLabel = t.format.toUpperCase();
        const title = downloading
          ? phase === "finding" ? "Finding the song…" : phase === "finishing" ? "Saving to this note…" : "Downloading audio…"
          : t.status === "error" ? "Download failed" : "Song link";
        return (
          <div key={t.key} className="flex items-center gap-3 rounded-xl p-2 pr-2.5"
            style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}>
            <div className="w-[52px] h-[52px] rounded-[10px] flex items-center justify-center flex-shrink-0"
              style={{ backgroundColor: "color-mix(in srgb, var(--foreground) 8%, transparent)", color: "var(--foreground)" }}>
              <Music2 size={20} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2" style={{ color: "var(--foreground)" }}>
                <p className="text-sm font-semibold" role={downloading ? "status" : undefined}>{title}</p>
                {percent !== null && downloading && <span className="text-xs font-medium tabular-nums" aria-hidden>{percent}%</span>}
              </div>
              <p className="text-[11px] truncate flex items-center gap-1" style={{ color: t.status === "error" ? "#ef4444" : "var(--muted-foreground)" }}>
                {t.status === "error" && <AlertCircle size={11} />}
                {t.status === "error" ? t.error : downloading ? `${source} · ${formatLabel}` : `${source} · save it to this note`}
              </p>
              {downloading && (
                <div className="mt-2">
                  <DownloadProgress label={`${source} audio download progress`} value={percent} />
                </div>
              )}
            </div>
            {!downloading && (
              <div className="flex shrink-0 items-center gap-1.5">
                {choices.length > 1 ? (
                  <select
                    aria-label={`${source} audio format`}
                    value={t.format}
                    onChange={(e) => setSelected((prev) => ({ ...prev, [t.key]: e.target.value as MusicFormat }))}
                    className="rounded-lg border px-1.5 py-2 text-xs font-semibold"
                    style={{ backgroundColor: "var(--card)", color: "var(--foreground)", borderColor: "var(--border)" }}
                  >
                    {choices.map(({ format }) => <option key={format} value={format}>{format.toUpperCase()}</option>)}
                  </select>
                ) : <span className="text-xs font-medium" style={{ color: "var(--muted-foreground)" }}>{formatLabel}</span>}
                {!isTooLarge(t.error) && (
                  <button onClick={() => void start(t.key, t.format)} disabled={data?.left_today === 0}
                    className="tap flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-semibold disabled:opacity-40"
                    style={{ backgroundColor: "var(--foreground)", color: "var(--background)" }}>
                    <Download size={14} /> {t.status === "error" ? "Retry" : "Download"}
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}
      {pending.length > 0 && data?.left_today != null && data.left_today <= 5 && (
        <p className="text-[11px] px-1" style={{ color: "var(--muted-foreground)" }}>
          {data.left_today === 0 ? `That's ${data.daily_limit} songs today. More tomorrow.` : `${data.left_today} song downloads left today.`}
        </p>
      )}
    </div>
  );
}
