"use client";

import Link from "next/link";
import { ListMusic } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { fetchMusic, loadMusicPlaylist } from "@/lib/api";
import { musicPlaylistPage } from "@/lib/media";

// Resolve visible cards in order so scrolling a long feed does not launch a
// burst of provider lookups. Resolved metadata is also cached on the server.
let lookups: Promise<unknown> = Promise.resolve();

export function PlaylistPreview({ ideaId, playlistKey, tile = false }: {
  ideaId: number; playlistKey: string; tile?: boolean;
}) {
  const ref = useRef<HTMLAnchorElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const node = ref.current;
    if (!node || visible) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: "100px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible]);

  const { data } = useSWR(visible ? ["playlist-preview", ideaId, playlistKey] : null, async () => {
    const next = lookups.then(async () => {
      const music = await fetchMusic(ideaId);
      const playlist = music.playlists?.find((item) => item.key === playlistKey);
      return playlist?.entries === null ? loadMusicPlaylist(ideaId, playlistKey) : playlist;
    });
    lookups = next.catch(() => {});
    return next;
  }, { revalidateOnFocus: false, shouldRetryOnError: false });

  const source = playlistKey.startsWith("yt:") ? "YouTube" : "Spotify";
  const title = data?.title ?? `${source} playlist`;
  return (
    <Link ref={ref} href={musicPlaylistPage(ideaId, playlistKey)} onClick={(e) => e.stopPropagation()}
      title={title} aria-label={`Open ${title}`}
      className={tile ? "tap tt-tile relative block w-full aspect-square overflow-hidden" :
        "tap mb-2 flex items-center gap-2.5 rounded-xl border border-border bg-card p-2"}>
      <span className={`relative grid shrink-0 place-items-center overflow-hidden bg-muted text-muted-foreground ${tile ? "size-full" : "size-12 rounded-lg"}`}>
        <ListMusic size={tile ? 28 : 20} aria-hidden="true" />
        {data?.artwork && (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={data.artwork} src={data.artwork} alt="" loading="lazy" decoding="async"
            className="absolute inset-0 size-full object-cover" onError={(e) => { e.currentTarget.hidden = true; }} />
        )}
      </span>
      <span className={tile ? "absolute inset-x-0 bottom-0 truncate bg-black/65 px-2 py-1.5 text-xs text-white" : "min-w-0 flex-1"}>
        <span className="block truncate text-sm font-semibold">{title}</span>
        {!tile && <span className="block text-xs text-muted-foreground">
          {data?.entry_count == null ? source : `${source} · ${data.entry_count} tracks`}
        </span>}
      </span>
    </Link>
  );
}
