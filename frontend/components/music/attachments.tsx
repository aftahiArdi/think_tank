"use client";

import { useEffect, useRef, useState } from "react";
import useSWR, { mutate as globalMutate } from "swr";
import {
  Download, FileText, FileArchive, FileSpreadsheet, ListMusic, Presentation, File as FileIcon,
  Pause, Play, Trash2, Check, AlertCircle, Music2,
} from "lucide-react";
import { toast } from "sonner";
import type { IdeaMedia } from "@/lib/types";
import { coverUrl, displayName, fileExtension, formatBytes, hasMusicPlaylist, musicKeys, trackInfo, uniqueAttachments } from "@/lib/media";
import { downloadMusic, downloadMusicPlaylist, fetchMusic, loadMusicPlaylist, musicPlaylistZipUrl, removeMusicDownload, type MusicFormat, type MusicPlaylist, type MusicTrack } from "@/lib/api";
import { play, pause, removeFromQueue, usePlayer, type Track } from "@/lib/player";
import { downloadFiles, saveToDevice, type SaveItem, type TransferProgress } from "@/lib/save-to-device";
import { getCurrentUsername } from "@/lib/biometric";
import { patchFeedIdea } from "@/lib/hooks/use-ideas";
import { haptics } from "@/lib/haptics";
import { Artwork } from "./player-bar";
import { CoverButton } from "./cover-button";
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

export function saveItem(media: IdeaMedia): SaveItem {
  const song = media.media_type === "audio" ? trackInfo(media.filename) : null;
  if (!song?.key) return { url: media.url, filename: media.filename, size: media.file_size };
  const filename = `${song.artist ? song.artist + " - " : ""}${song.title}.mp3`;
  if (fileExtension(media.filename) === "mp3") return { url: media.url, filename, size: media.file_size };
  return { url: "/api/flask/music/export/mp3/" + media.filename.split("/").map(encodeURIComponent).join("/"), filename };
}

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
  return uniqueAttachments(idea.media)
    .filter((m) => m.media_type === "audio" && !/(^|\/)\d+_voice-memo\./.test(m.filename))
    .map((m) => {
      const info = trackInfo(m.filename);
      const d = info.key ? details?.find((t) => t.key === info.key && t.format === fileExtension(m.filename)) : undefined;
      return {
        src: m.url,
        title: d?.title || info.title,
        artist: d?.artist || info.artist,
        // A cover the owner picked, else a downloaded song's own (the server's
        // copy; 404s to the title tile until it has one).
        artwork: m.cover || d?.artwork || (info.key ? coverUrl(m.filename) : null),
        palette: m.cover_palette ?? d?.palette ?? null,
        ideaId: idea.id,
      };
    });
}

/** A single playable row and save action for each song. */
export function SongRow({ track, queue, media, compact = false, onOpen, canRemove = false, onRemoved, canEditCover = false }: {
  track: Track; queue: Track[]; media?: IdeaMedia; compact?: boolean;
  onOpen?: (track: Track) => void; canRemove?: boolean; onRemoved?: () => void;
  /** The note's owner: may set, change or remove its album cover. */
  canEditCover?: boolean;
}) {
  const [removing, setRemoving] = useState(false);
  const player = usePlayer();
  const current = player.track?.src === track.src;
  const playing = current && player.playing;
  const songKey = media ? trackInfo(media.filename).key : null;
  const remove = async () => {
    if (!songKey || removing || !window.confirm("Remove this download from Think Tank? The note and its link will stay.")) return;
    setRemoving(true);
    try {
      const result = await removeMusicDownload(track.ideaId, songKey);
      removeFromQueue(result.urls);
      const next = await globalMutate<Idea>(`idea-${track.ideaId}`, (idea) => idea && {
        ...idea,
        media: idea.media.filter((item) => !result.urls.includes(item.url)),
        media_type: result.media_type,
        has_media: result.has_media,
      }, { revalidate: false });
      if (next) patchFeedIdea(track.ideaId, { media: next.media, media_type: next.media_type, has_media: next.has_media });
      void globalMutate(`music-${track.ideaId}`);
      onRemoved?.();
      haptics.success();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't remove the download");
    } finally {
      setRemoving(false);
    }
  };
  const activate = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    e.preventDefault();
    haptics.tap();
    if (onOpen) {
      if (!playing) play(track, queue);
      onOpen(track);
    } else if (playing) {
      pause();
    } else {
      play(track, queue);
    }
  };
  const size = compact ? 36 : 48;
  return (
    <div className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-xl ${compact ? "p-1.5" : "p-2.5"}`}
      onPointerDown={(e) => e.stopPropagation()}
      style={{
        backgroundColor: current ? "color-mix(in srgb, var(--foreground) 10%, var(--card))" : compact ? "var(--muted)" : "var(--card)",
        border: compact ? "none" : "1px solid var(--border)",
      }}>
      <button type="button" onClick={activate} title={track.title}
        aria-label={onOpen && playing ? `Open ${track.title}` : `${playing ? "Pause" : "Play"} ${track.title}`}
        className="tap flex min-w-0 items-center gap-2.5 text-left">
        <span className="relative shrink-0 overflow-hidden rounded-lg">
          <Artwork track={track} size={size} radius={8} />
          <span className="absolute inset-0 flex items-center justify-center bg-black/45 text-white" aria-hidden="true">
            {playing ? <Pause size={compact ? 13 : 17} fill="currentColor" />
              : <Play size={compact ? 13 : 17} fill="currentColor" />}
          </span>
        </span>
        <span className="min-w-0">
          <span className={`line-clamp-2 font-semibold ${compact ? "text-xs" : "text-sm"}`} style={{ color: "var(--foreground)" }}>{track.title}</span>
          <span className="block truncate text-[11px]" style={{ color: "var(--muted-foreground)" }}>
            {track.artist || "Audio"}{!compact && media ? ` · ${formatBytes(media.file_size)}` : ""}
          </span>
        </span>
      </button>
      {!compact && media && (
        <div className="flex shrink-0 items-center gap-1.5">
          {canEditCover && <CoverButton mediaId={media.id} ideaId={track.ideaId} hasCover={Boolean(media.cover)} onChanged={onRemoved} />}
          <SaveButton items={[saveItem(media)]} label={songKey ? "Save MP3" : "Save"} compact />
          {songKey && canRemove && (
            <button type="button" aria-label="Remove download" title="Remove download"
              disabled={removing} onClick={() => void remove()}
              className="tap grid h-8 w-8 place-items-center rounded-lg disabled:opacity-50"
              style={{ color: "var(--muted-foreground)", backgroundColor: "var(--muted)" }}>
              <Trash2 size={14} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const SOURCE_LABEL = { yt: "YouTube", sp: "Spotify" } as const;
// Server message for a song over 500 MB: trying again would not help.
const isTooLarge = (error?: string | null) => !!error && error.includes("500 MB");

function PlaylistArtwork({ url, collection = false, large = false }: { url?: string | null; collection?: boolean; large?: boolean }) {
  const Icon = collection ? ListMusic : Music2;
  return (
    <div className={`relative grid ${large ? "size-20" : "size-12"} shrink-0 place-items-center overflow-hidden rounded-lg`}
      style={{ backgroundColor: "color-mix(in srgb, var(--foreground) 8%, transparent)", color: "var(--foreground)" }}>
      <Icon size={20} aria-hidden="true" />
      {url && (
        // eslint-disable-next-line @next/next/no-img-element
        <img key={url} src={url} alt="" loading="lazy" decoding="async"
          className="absolute inset-0 size-full object-cover"
          onError={(event) => { event.currentTarget.hidden = true; }} />
      )}
    </div>
  );
}

/** Download buttons for the song links in a note, then its songs, ready to play. */
export function NoteSongs({ idea, onOpenSong, playlistKey, editCovers = false }: { idea: Pick<Idea, "id" | "content" | "media">; onOpenSong?: (track: Track) => void; playlistKey?: string; /** The viewer owns the note. */ editCovers?: boolean }) {
  const [selected, setSelected] = useState<Partial<Record<string, MusicFormat>>>({});
  const [expanded, setExpanded] = useState<string[]>([]);
  const [loading, setLoading] = useState<string[]>([]);
  const [startingPlaylist, setStartingPlaylist] = useState<string | null>(null);
  const openedPlaylist = useRef<string | null>(null);
  const directKeys = musicKeys(idea.content);
  const hasLinks = directKeys.length > 0 || hasMusicPlaylist(idea.content);
  const { data, mutate } = useSWR(hasLinks ? `music-${idea.id}` : null, () => fetchMusic(idea.id), {
    // The app-wide 10s dedupe would skip most updates during the transfer.
    dedupingInterval: 500,
    // Poll only while something is downloading (start() marks it so at once).
    refreshInterval: (latest) => (
      latest?.tracks.some((t) => t.status === "downloading" || t.status === "queued")
      || latest?.playlists?.some((playlist) => playlist.batch?.status === "running") ? 700 : 0
    ),
  });
  const tracks = data?.tracks ?? [];
  const readyCount = tracks.filter((t) => t.status === "ready").length;

  // When a download lands, refresh the note so the song appears as an attachment.
  const seenReady = useRef<number | null>(null);
  useEffect(() => {
    if (!data) return;
    if (seenReady.current !== null && readyCount > seenReady.current) {
      haptics.success();
      // A song downloaded from someone else's shared post: refresh that page.
      void globalMutate(`feed-idea-${idea.id}`);
      globalMutate<Idea>(`idea-${idea.id}`).then((fresh) => {
        if (fresh) patchFeedIdea(idea.id, { media: fresh.media, media_type: fresh.media_type, has_media: fresh.has_media });
      }).catch(() => {});
    }
    seenReady.current = readyCount;
  }, [readyCount, data, idea.id]);

  const songs = noteTracks(idea, tracks);
  const songMedia = uniqueAttachments(idea.media).filter((m) => m.media_type === "audio" && !/(^|\/)\d+_voice-memo\./.test(m.filename));
  const playlists = (data?.playlists ?? []).filter((playlist) => !playlistKey || playlist.key === playlistKey);
  const pagePlaylist = playlistKey ? playlists[0] : undefined;
  useEffect(() => {
    if (!pagePlaylist || pagePlaylist.entries !== null) return;
    const target = `${idea.id}:${pagePlaylist.key}`;
    if (openedPlaylist.current === target) return;
    openedPlaylist.current = target;
    const key = pagePlaylist.key;
    setLoading((keys) => [...keys, key]);
    loadMusicPlaylist(idea.id, key).then(() => mutate()).catch((error) => {
      toast.error(error instanceof Error ? error.message : "Couldn't load the playlist");
    }).finally(() => setLoading((keys) => keys.filter((item) => item !== key)));
  }, [pagePlaylist, idea.id, mutate]);

  function getChoices(key: string) {
    const existing = tracks.filter((t) => t.key === key);
    if (existing.some((t) => t.status === "ready")) return [];
    if (existing.length > 0) return existing;
    return (["mp3", "m4a"] as const).map((format): MusicTrack => ({
      key, format, source: key.startsWith("yt:") ? "yt" : "sp", status: "idle", progress: 0,
    }));
  }

  async function togglePlaylist(playlist: MusicPlaylist) {
    if (expanded.includes(playlist.key)) {
      setExpanded((keys) => keys.filter((key) => key !== playlist.key));
      return;
    }
    if (loading.includes(playlist.key)) return;
    if (playlist.entries === null) {
      setLoading((keys) => [...keys, playlist.key]);
      try {
        await loadMusicPlaylist(idea.id, playlist.key);
        await mutate();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Couldn't load the playlist");
        return;
      } finally {
        setLoading((keys) => keys.filter((key) => key !== playlist.key));
      }
    }
    setExpanded((keys) => [...keys, playlist.key]);
  }

  async function downloadAll(key: string) {
    if (startingPlaylist) return;
    setStartingPlaylist(key);
    haptics.tap();
    try {
      await downloadMusicPlaylist(idea.id, key);
      await mutate();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't start the playlist download");
    } finally {
      setStartingPlaylist(null);
    }
  }

  const start = async (key: string, format: MusicFormat) => {
    haptics.tap();
    await mutate((cur) => {
      if (!cur) return cur;
      const running: MusicTrack = {
        key, format, source: key.startsWith("yt:") ? "yt" : "sp",
        status: "downloading", phase: "finding", progress: 0,
      };
      const remaining = cur.tracks.filter((t) => t.key !== key || t.format !== format);
      return { ...cur, tracks: [...remaining, running] };
    }, { revalidate: false });
    try {
      await downloadMusic(idea.id, key, format);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't start the download");
    }
    void mutate();
  };

  function renderDownload(key: string, trackName?: string, artwork?: string | null) {
    const choices = getChoices(key).sort((a, b) => a.format === b.format ? 0 : a.format === "mp3" ? -1 : 1);
    const t = choices.find((item) => item.status === "downloading" || item.status === "queued")
      ?? choices.find((item) => item.format === selected[key]) ?? choices[0];
    if (!t) {
      return trackName ? (
        <p key={key} className="px-2 py-1.5 text-sm" style={{ color: "var(--muted-foreground)" }}>
          {trackName} · Saved
        </p>
      ) : null;
    }
    const downloading = t.status === "downloading";
    const queued = t.status === "queued";
    const phase = t.phase ?? (t.progress > 0 ? "transferring" : "finding");
    const percent = phase === "transferring" && t.progress > 0 ? Math.min(99, Math.round(t.progress * 100)) : null;
    const source = SOURCE_LABEL[t.source];
    const formatLabel = t.format.toUpperCase();
    const title = downloading
      ? phase === "finding" ? "Finding the song…" : phase === "finishing" ? "Saving to this note…" : "Downloading audio…"
      : queued ? "Queued" : t.status === "error" ? "Download failed" : "Song link";
    return (
      <div key={t.key} className="flex items-center gap-3 rounded-xl p-2 pr-2.5"
        style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}>
        <PlaylistArtwork url={artwork} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2" style={{ color: "var(--foreground)" }}>
            <p className="text-sm font-semibold" role={downloading ? "status" : undefined}>{trackName ?? title}</p>
            {percent !== null && downloading && <span className="text-xs font-medium tabular-nums" aria-hidden>{percent}%</span>}
          </div>
          <p className="text-[11px] truncate flex items-center gap-1" style={{ color: t.status === "error" ? "#ef4444" : "var(--muted-foreground)" }}>
            {t.status === "error" && <AlertCircle size={11} />}
            {t.status === "error" ? t.error : queued ? "Queued for MP3" : downloading
              ? `${trackName ? title : source} · ${formatLabel}` : `${source} · save it to this note`}
          </p>
          {downloading && (
            <div className="mt-2">
              <DownloadProgress label={`${source} audio download progress`} value={percent} />
            </div>
          )}
        </div>
        {!downloading && !queued && (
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
                <Download size={14} /> {t.status === "error" ? "Retry" : `Download ${formatLabel}`}
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  const pending = data?.enabled && !playlistKey ? directKeys.map((key) => renderDownload(key)).filter(Boolean) : [];
  if (playlistKey && !pagePlaylist) {
    return <p role="status" className="text-sm text-muted-foreground">{data ? "Playlist unavailable." : "Loading playlist…"}</p>;
  }
  if (songs.length === 0 && pending.length === 0 && playlists.length === 0) return null;
  return (
    <div className="space-y-2">
      {!playlistKey && songs.map((t, i) => <SongRow onOpen={onOpenSong} canRemove={data?.can_remove ?? false} canEditCover={editCovers} key={t.src} track={t} queue={songs} media={songMedia[i]} />)}
      {pending}
      {playlists.map((playlist) => {
        const open = Boolean(playlistKey) || expanded.includes(playlist.key);
        const waiting = loading.includes(playlist.key);
        const tracksInPlaylist = playlist.entries?.length ?? 0;
        const remaining = tracksInPlaylist - (playlist.saved_count ?? 0);
        const limit = data?.daily_limit ?? 30;
        const tooLarge = playlist.truncated || (playlist.entry_count ?? 0) > limit;
        const overQuota = remaining > (data?.left_today ?? 0);
        const batch = playlist.batch;
        const downloading = batch?.status === "running";
        const starting = startingPlaylist === playlist.key;
        const playlistSongs = playlist.entries?.flatMap((entry) => {
          const index = songMedia.findIndex((item) => trackInfo(item.filename).key === entry.key);
          return index < 0 ? [] : [songs[index]];
        }) ?? [];
        return (
          <div key={playlist.key} className="space-y-2 rounded-xl border p-2.5"
            style={{ backgroundColor: "var(--card)", borderColor: "var(--border)" }}>
            <div className="flex items-center gap-2.5" style={{ color: "var(--foreground)" }}>
              <PlaylistArtwork url={playlist.artwork} collection large={Boolean(playlistKey)} />
              <div className="min-w-0 flex-1">
                {playlistKey
                  ? <h1 className="line-clamp-2 text-2xl font-semibold">{playlist.title ?? `${SOURCE_LABEL[playlist.source]} playlist`}</h1>
                  : <p className="truncate text-sm font-semibold">{playlist.title ?? `${SOURCE_LABEL[playlist.source]} playlist`}</p>}
                {playlist.entries && (
                  <p className="text-xs" style={{ color: "var(--muted-foreground)" }}>
                    {playlist.truncated ? `First ${playlist.entries.length} tracks` : `${tracksInPlaylist} tracks`}
                  </p>
                )}
              </div>
              {(!playlistKey || playlist.entries === null) && (
              <button type="button" disabled={waiting} aria-expanded={open} onClick={() => void togglePlaylist(playlist)}
                className="shrink-0 rounded-lg px-2.5 py-2 text-xs font-semibold disabled:opacity-50"
                style={{ backgroundColor: "var(--foreground)", color: "var(--background)" }}>
                {waiting ? "Loading tracks…" : playlist.entries === null ? "Load tracks" : open ? "Hide tracks" : "Show tracks"}
              </button>
              )}
            </div>
            {tracksInPlaylist > 0 && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                {playlistKey && playlistSongs.length > 0 && (
                  <button type="button" onClick={() => play(playlistSongs[0], playlistSongs)}
                    className="tap inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-2 text-xs font-semibold">
                    <Play size={14} /> Play saved tracks
                  </button>
                )}
                {remaining > 0 && !downloading && (
                  <button type="button" disabled={tooLarge || overQuota || Boolean(startingPlaylist)}
                    onClick={() => void downloadAll(playlist.key)}
                    className="tap inline-flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-semibold disabled:opacity-40"
                    style={{ backgroundColor: "var(--foreground)", color: "var(--background)" }}>
                    <Download size={14} /> {starting ? "Starting…" : "Download all MP3"}
                  </button>
                )}
                {remaining === 0 && !tooLarge && (
                  <a href={musicPlaylistZipUrl(idea.id, playlist.key)} download
                    className="tap inline-flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-semibold"
                    style={{ backgroundColor: "var(--foreground)", color: "var(--background)" }}>
                    <Download size={14} /> Save all
                  </a>
                )}
                {tooLarge ? <p className="text-xs text-muted-foreground">Download all is limited to {limit} songs per playlist.</p>
                  : overQuota && !downloading ? <p className="text-xs text-muted-foreground">{data?.left_today ?? 0} downloads left today for {remaining} remaining songs.</p>
                  : remaining === 0 ? <p className="text-xs text-muted-foreground">MP3 ZIP file</p> : null}
              </div>
            )}
            {batch && (downloading || batch.failed > 0) && (
              <div className="space-y-1.5">
                <p role="status" className="text-xs text-muted-foreground">
                  {batch.status === "interrupted" ? "Download interrupted · " : ""}
                  {batch.saved} of {batch.total} saved{batch.failed > 0 ? ` · ${batch.failed} failed` : ""}
                </p>
                {downloading && <DownloadProgress label="Playlist download progress" value={Math.round(batch.progress * 100)} />}
              </div>
            )}
            {open && playlist.entries !== null && (playlist.entries.length
              ? playlist.entries.map((entry) => {
                const index = playlistKey ? songMedia.findIndex((item) => trackInfo(item.filename).key === entry.key) : -1;
                return index < 0 ? renderDownload(entry.key, entry.title, entry.artwork ?? playlist.artwork)
                  : <SongRow key={entry.key} track={songs[index]} queue={playlistSongs} media={songMedia[index]} canRemove={data?.can_remove ?? false} canEditCover={editCovers} />;
              })
              : <p className="px-1 text-xs" style={{ color: "var(--muted-foreground)" }}>No downloadable tracks were found in this playlist.</p>)}
          </div>
        );
      })}
      {(pending.length > 0 || playlists.length > 0) && data?.left_today != null && data.left_today <= 5 && (
        <p className="text-[11px] px-1" style={{ color: "var(--muted-foreground)" }}>
          {data.left_today === 0 ? `That's ${data.daily_limit} songs today. More tomorrow.` : `${data.left_today} song downloads left today.`}
        </p>
      )}
    </div>
  );
}
