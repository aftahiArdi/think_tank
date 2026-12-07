"use client";

// Your own attachments and links by type (GET /library), as a list or as icons.
// Opens on Audio: tap a song and the rest of the list queues behind it in the
// app-wide player.
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import useSWRInfinite from "swr/infinite";
import { Disc3, Download, ExternalLink, FileText, Image as ImageIcon, LayoutGrid, Link2, List, Music2, Pause, Play, Search, Video, Youtube } from "lucide-react";
import { FileCard, NoteSongs, SaveButton, SongRow, saveItem } from "@/components/music/attachments";
import { Artwork } from "@/components/music/player-bar";
import { PlaylistPreview } from "@/components/music/playlist-preview";
import { extractYouTubeVideoId } from "@/components/ui/youtube-preview";
import { fetchIdea } from "@/lib/api";
import { haptics } from "@/lib/haptics";
import {
  LIBRARY_TYPES, audioQueue, libraryUrl, readView, searchPlaceholder, songFor, toTrack,
  type LibraryPage, type LibraryType, type LinkItem, type MediaItem, type ViewMode,
} from "@/lib/library";
import { displayName, fileExtension, isVoiceMemo, musicKeys, musicPlaylistKey, uniqueAttachments } from "@/lib/media";
import { extendQueue, play, usePlayer, type Track } from "@/lib/player";
import { thumbUrl } from "@/lib/utils/thumb";
import type { Idea, IdeaMedia } from "@/lib/types";

async function fetchPage(url: string): Promise<LibraryPage> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Request failed: ${res.status}`);
  return res.json();
}

// Kept while the app is open, so coming back lands on the same chip and search.
let lastType: LibraryType = "audio";
let lastText = "";
const VIEWS_KEY = "tt-library-view";

// Loads the pages after the ones on screen so the music plays on through the
// whole list, even after leaving this tab.
let filling = false;
async function fillQueue(q: string, next: string, loaded: MediaItem[]) {
  if (filling) return;
  filling = true;
  try {
    let items = loaded;
    let cursor: string | null = next;
    for (let page = 0; cursor && page < 20; page++) {
      const more: LibraryPage = await fetchPage(libraryUrl("audio", q, cursor));
      items = items.concat(more.items as MediaItem[]);
      cursor = more.next;
      extendQueue(songsOf(items));
    }
  } catch {
    // Offline: the queue just ends at what is loaded.
  } finally {
    filling = false;
  }
}

/** The songs of a list, in order (voice memos play alone, never in a queue). */
function songsOf(items: MediaItem[]): Track[] {
  const first = items.find((m) => !isVoiceMemo(m));
  return first ? audioQueue(items, first) : [];
}

const muted = { color: "var(--muted-foreground)" };
const card = { backgroundColor: "var(--card)", border: "1px solid var(--border)" };
// Icon tiles wear the theme's frame (.tt-tile: its border colour and a scaled
// version of its card corners; see themes.css). Not .tt-card, which several
// themes pad and decorate for full note cards.
const tile = "tap tt-tile relative block w-full aspect-square overflow-hidden";
const TYPE_ICONS = { audio: Music2, youtube: Youtube, spotify: Disc3, links: Link2, video: Video, image: ImageIcon, file: FileText } as const;

function toMedia(m: MediaItem): IdeaMedia {
  return { id: m.id, filename: m.filename, media_type: m.media_type, file_size: m.file_size, url: m.url, cover: m.cover, cover_palette: m.cover_palette } as IdeaMedia;
}

// No <video> until a tap: a page of clips would all start loading at once.
function VideoTile({ src, square = false }: { src: string; square?: boolean }) {
  const [active, setActive] = useState(false);
  if (active) return <video src={src} controls playsInline autoPlay className={`w-full aspect-video rounded-lg bg-black ${square ? "col-span-3" : ""}`} />;
  return (
    <button type="button" aria-label="Play video" onClick={() => { haptics.tap(); setActive(true); }}
      className={`tap w-full flex items-center justify-center ${square ? "tt-tile aspect-square" : "rounded-lg aspect-video"}`} style={{ backgroundColor: "var(--muted)" }}>
      <span className="w-11 h-11 rounded-full flex items-center justify-center" style={{ backgroundColor: "rgba(0,0,0,0.45)" }}>
        <Play size={20} fill="white" strokeWidth={0} style={{ marginLeft: 2 }} />
      </span>
    </button>
  );
}

/** A song as just its cover: tap to play it and open its note. Uploads have no
 *  cover, so those carry their name. */
function CoverTile({ track, queue, onOpen }: { track: Track; queue: Track[]; onOpen: (track: Track) => void }) {
  const p = usePlayer();
  const current = p.track?.src === track.src;
  const playing = current && p.playing;
  return (
    <button type="button" aria-label={`Play ${track.title} and open its note`} title={track.title} className={tile}
      onClick={() => { haptics.tap(); if (!playing) play(track, queue); onOpen(track); }}>
      <Artwork track={track} size="100%" radius={0} />
      {!track.artwork && (
        <span className="absolute inset-x-0 bottom-0 px-1.5 pb-1 pt-3 text-[11px] font-semibold truncate text-white"
          style={{ background: "linear-gradient(transparent, rgba(0,0,0,0.65))" }}>{track.title}</span>
      )}
      {current && (
        <span className="absolute inset-0 flex items-center justify-center text-white" style={{ backgroundColor: "rgba(0,0,0,0.35)" }}>
          {playing ? <Pause size={28} fill="currentColor" strokeWidth={0} /> : <Play size={28} fill="currentColor" strokeWidth={0} />}
        </span>
      )}
    </button>
  );
}

/** A link as an icon: its downloaded song if there is one, else a tile that
 *  opens its note (where a song can be downloaded). */
function LinkTile({ item, audio, queue, onOpen }: { item: LinkItem; audio: NonNullable<LinkItem["media"]>; queue: Track[]; onOpen: (track: Track) => void }) {
  const playlist = musicPlaylistKey(item.url);
  if (playlist) return <PlaylistPreview ideaId={item.idea_id} playlistKey={playlist} tile />;
  const song = songFor(item.url, audio);
  if (song) {
    const track = toTrack({ ...song, kind: "media", idea_id: item.idea_id, original_name: "", timestamp: item.timestamp, snippet: "" });
    return <CoverTile track={track} queue={queue} onOpen={onOpen} />;
  }
  const video = extractYouTubeVideoId(item.url);
  const host = item.url.replace(/^https?:\/\/(www\.)?/, "").split("/")[0];
  return (
    <Link href={`/ideas/${item.idea_id}`} aria-label={`Open the note with ${item.url}`} title={item.snippet || item.url} className={tile} style={card}>
      {video ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`https://img.youtube.com/vi/${video}/mqdefault.jpg`} alt="" loading="lazy" className="w-full h-full object-cover" />
      ) : (
        <span className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-1.5" style={{ color: "var(--foreground)" }}>
          <Link2 size={24} />
          <span className="max-w-full truncate text-[11px]">{host}</span>
        </span>
      )}
      {musicKeys(item.url).length > 0 && (
        <span className="absolute top-1 right-1 rounded-full p-1 text-white" style={{ backgroundColor: "rgba(0,0,0,0.55)" }}><Download size={12} aria-label="Not downloaded" /></span>
      )}
    </Link>
  );
}

function FileTile({ m }: { m: MediaItem }) {
  return (
    <div className="flex flex-col gap-1">
      <Link href={`/ideas/${m.idea_id}`} className={tile} style={card} title={displayName(m.filename)}>
        <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 px-1.5" style={{ color: "var(--foreground)" }}>
          <FileText size={26} />
          <span className="text-[10px] font-bold uppercase">{fileExtension(m.filename) || "file"}</span>
          <span className="max-w-full truncate text-[11px]" style={muted}>{displayName(m.filename)}</span>
        </span>
      </Link>
      <SaveButton items={[saveItem(toMedia(m))]} compact />
    </div>
  );
}

function NoteLink({ ideaId, snippet, timestamp }: { ideaId: number; snippet: string; timestamp: string | null }) {
  return (
    <Link href={`/ideas/${ideaId}`} className="block px-1 pt-1 text-[11px] truncate" style={muted}>
      {(timestamp ?? "").slice(0, 10)}{snippet ? ` · ${snippet}` : " · Open note"}
    </Link>
  );
}

// NoteSongs asks the server about the note's songs, so it is only mounted for
// notes near the screen. It also asks SWR to refetch `idea-<id>` when a
// download lands; listening on that key is what makes the new song show up.
function LinkSongs({ item, onOpen }: { item: LinkItem; onOpen: (track: Track) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || near) return;
    const seen = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) setNear(true); }, { rootMargin: "250px" });
    seen.observe(el);
    return () => seen.disconnect();
  }, [near]);
  return <div ref={ref} className="min-h-px">{near && <LoadedSongs item={item} onOpen={onOpen} />}</div>;
}

function LoadedSongs({ item, onOpen }: { item: LinkItem; onOpen: (track: Track) => void }) {
  const stub = { id: item.idea_id, content: item.content ?? "", media: item.media ?? [] } as unknown as Idea;
  const { data } = useSWR<Idea>(`idea-${item.idea_id}`, () => fetchIdea(item.idea_id), { fallbackData: stub, revalidateOnMount: false });
  return <NoteSongs idea={data ?? stub} onOpenSong={onOpen} />;
}

function LinkRow({ item, withSongs, onOpen }: { item: LinkItem; withSongs: boolean; onOpen: (track: Track) => void }) {
  const playlist = musicPlaylistKey(item.url);
  if (playlist) return <PlaylistPreview ideaId={item.idea_id} playlistKey={playlist} />;
  return (
    <div>
      <a href={item.url} target="_blank" rel="noopener noreferrer"
        className="tap tt-card flex items-center gap-3 p-3" style={{ color: "var(--foreground)" }}>
        <span className="min-w-0 flex-1 text-sm truncate">{item.url.replace(/^https?:\/\/(www\.)?/, "")}</span>
        <ExternalLink size={15} className="flex-shrink-0" style={muted} />
      </a>
      {withSongs && <LinkSongs item={item} onOpen={onOpen} />}
      <NoteLink ideaId={item.idea_id} snippet={item.snippet} timestamp={item.timestamp} />
    </div>
  );
}

function ImageRow({ m }: { m: MediaItem }) {
  return (
    <Link href={`/ideas/${m.idea_id}`} className="tap tt-card flex items-center gap-3 p-2">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={thumbUrl(m.url, 240)} alt="" loading="lazy" className="w-[52px] h-[52px] rounded-[10px] object-cover" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold truncate" style={{ color: "var(--foreground)" }}>{m.snippet || displayName(m.filename)}</span>
        <span className="block text-[11px]" style={muted}>{(m.timestamp ?? "").slice(0, 10)}</span>
      </span>
    </Link>
  );
}

/** `stamp` changes when your notes or their attachments change. */
export function LibraryView({ stamp }: { stamp?: string }) {
  const [type, setType] = useState<LibraryType>(lastType);
  const [text, setText] = useState(lastText);
  const [q, setQ] = useState(lastText);
  useEffect(() => { lastType = type; lastText = text; }, [type, text]);
  useEffect(() => {
    const t = setTimeout(() => setQ(text), 250);
    return () => clearTimeout(t);
  }, [text]);

  const [views, setViews] = useState(() => (typeof window === "undefined" ? null : localStorage.getItem(VIEWS_KEY)));
  const view = readView(type, views);
  const toggleView = () => {
    haptics.tap();
    const all = Object.fromEntries(LIBRARY_TYPES.map((t) => [t.key, readView(t.key, views)]));
    const next = JSON.stringify({ ...all, [type]: view === "grid" ? "list" : "grid" satisfies ViewMode });
    setViews(next);
    try { localStorage.setItem(VIEWS_KEY, next); } catch { /* private mode: lasts until closed */ }
  };

  // The URL is the cache key, so a late answer for one chip can't fill another.
  const { data, error, isLoading, size, setSize, mutate } = useSWRInfinite<LibraryPage>(
    (index, previous) => {
      if (previous && !previous.next) return null;
      return libraryUrl(type, q, index === 0 ? null : previous?.next);
    },
    fetchPage,
    // Always refetch on coming back: a note may just have been deleted.
    { revalidateOnMount: true, dedupingInterval: 0 },
  );
  const seenStamp = useRef(stamp);
  useEffect(() => {
    if (seenStamp.current === stamp) return;
    seenStamp.current = stamp;
    void mutate();
  }, [stamp, mutate]);

  const items = data?.flatMap((page) => page.items) ?? [];
  const media = uniqueAttachments(items.filter((i): i is MediaItem => i.kind === "media"));
  const links = items.filter((i): i is LinkItem => i.kind === "link");
  const nextPage = data?.[data.length - 1]?.next ?? null;
  const loadingMore = size > (data?.length ?? 0) && !error;
  const label = LIBRARY_TYPES.find((t) => t.key === type)!.label;
  const songLinks = type === "youtube" || type === "spotify";

  // A note's text and audio come once, on its first link.
  const notes = new Map(links.filter((l) => l.content !== undefined).map((l) => [l.idea_id, l]));
  const linkQueue = links.flatMap((l) => {
    const song = songFor(l.url, notes.get(l.idea_id)?.media ?? []);
    return song ? [toTrack({ ...song, kind: "media", idea_id: l.idea_id, original_name: "", timestamp: l.timestamp, snippet: "" })] : [];
  });

  // If what is playing is the start of this list, let it carry on past this page.
  const player = usePlayer();
  const songs = type === "audio" ? songsOf(media) : [];
  const playingThis = player.queue.length > 0 && player.queue.every((t, i) => songs[i]?.src === t.src);
  const loadedKey = `${playingThis}|${player.track?.src}|${songs.length}|${nextPage}`;
  useEffect(() => {
    if (type !== "audio" || !player.track) return;
    extendQueue(songs);
    if (playingThis && nextPage) void fillQueue(q, nextPage, media);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadedKey covers what is read
  }, [loadedKey]);

  // A tapped song opens its note while it plays. Chip, search, view and scroll
  // are all kept, so Back returns to this exact spot.
  const router = useRouter();
  const openNote = (track: Track) => {
    // This view is about to go away: line up the rest of the list first.
    if (type === "audio" && nextPage) void fillQueue(q, nextPage, media);
    router.push(`/ideas/${track.ideaId}`);
  };

  const pick = (next: LibraryType) => {
    haptics.tap();
    setType(next);
  };

  const grid = () => {
    if (type === "audio") return media.map((m) => <CoverTile key={m.id} track={toTrack(m)} queue={audioQueue(media, m)} onOpen={openNote} />);
    if (type === "image") return media.map((m) => (
      <Link key={m.id} href={`/ideas/${m.idea_id}`} className={tile} style={{ backgroundColor: "var(--muted)" }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={thumbUrl(m.url, 240)} alt={m.snippet || m.original_name} loading="lazy" className="w-full h-full object-cover" />
      </Link>
    ));
    if (type === "video") return media.map((m) => <VideoTile key={m.id} src={m.url} square />);
    if (type === "file") return media.map((m) => <FileTile key={m.id} m={m} />);
    return links.map((l) => (
      <LinkTile key={`${l.idea_id}-${l.url}`} item={l} audio={songLinks ? notes.get(l.idea_id)?.media ?? [] : []} queue={linkQueue} onOpen={openNote} />
    ));
  };

  const list = () => {
    if (type === "audio") return media.map((m) => (
      <div key={m.id}>
        <SongRow track={toTrack(m)} queue={audioQueue(media, m)} media={toMedia(m)} onOpen={openNote}
          canRemove canEditCover onRemoved={() => void mutate()} />
        <NoteLink ideaId={m.idea_id} snippet={m.snippet} timestamp={m.timestamp} />
      </div>
    ));
    if (type === "image") return media.map((m) => <ImageRow key={m.id} m={m} />);
    if (type === "video") return media.map((m) => (
      <div key={m.id}>
        <VideoTile src={m.url} />
        <NoteLink ideaId={m.idea_id} snippet={m.snippet} timestamp={m.timestamp} />
      </div>
    ));
    if (type === "file") return media.map((m) => (
      <div key={m.id}>
        <FileCard media={toMedia(m)} />
        <NoteLink ideaId={m.idea_id} snippet={m.snippet} timestamp={m.timestamp} />
      </div>
    ));
    return links.map((l) => <LinkRow key={`${l.idea_id}-${l.url}`} item={l} withSongs={songLinks && l.content !== undefined} onOpen={openNote} />);
  };

  return (
    <div>
      <div className="flex gap-2 mb-3">
        <div className="tt-well flex flex-1 min-w-0 items-center gap-2 rounded-xl px-3 py-2.5" style={card}>
          <Search size={16} style={muted} />
          <input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder={searchPlaceholder(type)}
            aria-label="Search library" className="flex-1 min-w-0 bg-transparent outline-none text-base" style={{ color: "var(--foreground)" }} />
        </div>
        <button type="button" onClick={toggleView} aria-label={view === "grid" ? "Show as list" : "Show as icons"}
          title={view === "grid" ? "Show as list" : "Show as icons"}
          className="tap tt-well w-[46px] flex-shrink-0 rounded-xl flex items-center justify-center" style={{ ...card, color: "var(--foreground)" }}>
          {view === "grid" ? <List size={18} /> : <LayoutGrid size={18} />}
        </button>
      </div>
      {/* The same segmented row as the Ideas screen's type filter, so every
          theme draws it the way it draws that one (.tt-well / .tt-thumb). */}
      <div className="tt-well flex overflow-x-auto rounded-xl p-0.5 mb-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist" style={card}>
        {LIBRARY_TYPES.map((t) => {
          const on = t.key === type;
          const Icon = TYPE_ICONS[t.key];
          return (
            <button key={t.key} role="tab" aria-selected={on} onClick={() => pick(t.key)}
              className={`flex-[1_0_auto] min-w-[42px] px-0.5 flex flex-col items-center gap-1 py-2 rounded-lg transition-colors duration-150 ${on ? "tt-thumb" : ""}`}
              style={{ backgroundColor: on ? "var(--foreground)" : "transparent", color: on ? "var(--background)" : "var(--muted-foreground)" }}>
              <Icon size={14} strokeWidth={2} aria-hidden />
              {/* Never cut short: in a theme with wide lettering the row scrolls instead. */}
              <span className="text-[9px] font-semibold leading-none whitespace-nowrap">{t.label}</span>
            </button>
          );
        })}
      </div>

      {error && !data ? (
        <button onClick={() => void mutate()} className="w-full py-10 text-sm" style={muted}>
          Couldn&apos;t load your library. Tap to retry.
        </button>
      ) : isLoading ? (
        <p className="py-10 text-center text-sm" style={muted}>Loading…</p>
      ) : items.length === 0 ? (
        <p className="py-10 text-center text-sm" style={muted}>
          {q.trim() ? `Nothing in ${label} matches “${q.trim()}”.` : `Nothing in ${label} yet.`}
        </p>
      ) : view === "grid" ? (
        <div data-view="grid" className="grid grid-cols-3 gap-x-3 gap-y-3.5 items-start">{grid()}</div>
      ) : (
        <div data-view="list" className="flex flex-col gap-2.5">{list()}</div>
      )}

      {data && (nextPage || error) && (
        <button onClick={() => void (error ? mutate() : setSize(size + 1))} disabled={loadingMore}
          className="tap w-full mt-4 rounded-xl py-3 text-sm font-semibold" style={{ ...card, color: "var(--foreground)" }}>
          {error ? "Couldn't load more. Tap to retry." : loadingMore ? "Loading…" : "Load more"}
        </button>
      )}
    </div>
  );
}
