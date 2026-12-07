import type { Metadata } from "next";
import { findLinks } from "@/lib/links";
import { notFound } from "next/navigation";
import { Download, FileText, Mic, Music } from "lucide-react";
import { cache } from "react";
import { publicUrl } from "@/lib/google-auth";
import { SaveSharedNote } from "@/components/ideas/save-shared-note";
import { loadPublicNote, type PublicMedia, type PublicNote } from "@/lib/public-note";

// A note shared by public link. Read-only, no sign-in. Shows only what
// public_links.py returns: text, attachments and (if the owner chose) the
// thread. Never the author, their location, or anything else in the app.

export const dynamic = "force-dynamic";

// One load per request for both the page and its metadata (and one view counted).
const load = cache(loadPublicNote);

/** What the link says it is: by attachment type, never the note's own text. */
function label(note: PublicNote | null) {
  if (!note || note.media.length === 0) return "A note";
  const kinds = new Set(note.media.map((m) => (m.kind === "song" || m.kind === "voice" ? "audio" : m.kind)));
  if (kinds.size > 1) return "Media";
  const many = note.media.length > 1;
  switch ([...kinds][0]) {
    case "audio": return "Audio";
    case "image": return many ? "Images" : "An image";
    case "video": return many ? "Videos" : "A video";
    default: return many ? "Files" : "A file";
  }
}

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const { token } = await params;
  const note = await load(token);
  const what = label(note);
  // An audio cover the owner set (or a song's own) is the link's preview picture.
  const covered = note?.media.find((m) => (m.kind === "song" || m.kind === "voice") && m.cover);
  const images = covered ? [{ url: `${publicUrl()}/s/${token}/c/${covered.id}`, width: 600, height: 600 }] : undefined;
  return {
    // Generic on purpose: a chat app's link preview shows only the kind, not the note.
    title: `${what} from Think Tank`,
    description: "Shared from Think Tank",
    openGraph: { title: `${what} from Think Tank`, description: "Shared from Think Tank", siteName: "Think Tank", images },
    twitter: images ? { card: "summary", images } : undefined,
    robots: { index: false, follow: false, nocache: true },
    referrer: "no-referrer",
  };
}

const when = new Intl.DateTimeFormat("en-CA", {
  weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit",
  timeZone: "UTC",
});

// Note timestamps are Vancouver wall-clock time without a zone; show them as written.
function written(stamp: string) {
  const d = new Date(stamp.replace(" ", "T") + "Z");
  return Number.isNaN(d.getTime()) ? stamp : when.format(d);
}

/** Text with links made clickable (lib/links.ts). React escapes everything else. */
function Linked({ text }: { text: string }) {
  const parts: React.ReactNode[] = [];
  let last = 0;
  for (const link of findLinks(text)) {
    if (link.start > last) parts.push(text.slice(last, link.start));
    parts.push(
      <a key={link.start} href={link.href} target="_blank" rel="noopener noreferrer nofollow ugc"
        className="underline underline-offset-2 break-all">{link.text}</a>,
    );
    last = link.end;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

function size(n: number | null) {
  if (!n) return "";
  const units = ["B", "KB", "MB", "GB"];
  let u = 0, v = n;
  while (v >= 1024 && u < units.length - 1) { v /= 1024; u++; }
  return `${v.toFixed(u ? 1 : 0)} ${units[u]}`;
}

function Attachment({ token, m }: { token: string; m: PublicMedia }) {
  const src = `/s/${token}/m/${m.id}`;
  const box = "rounded-2xl border border-border bg-card overflow-hidden";
  if (m.kind === "image") {
    return (
      <a href={src} target="_blank" rel="noopener noreferrer" className={box + " block"}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`${src}?w=1080`} alt="" loading="lazy" className="w-full h-auto block" />
      </a>
    );
  }
  if (m.kind === "video") {
    return <video src={src} controls playsInline preload="metadata" className={box + " w-full block bg-black"} />;
  }
  if (m.kind === "song" || m.kind === "voice") {
    return (
      <div className={box + " p-3"}>
        <div className="flex items-center gap-3 mb-2">
          {m.cover ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={`/s/${token}/c/${m.id}`} alt="" className="size-12 rounded-lg object-cover" />
          ) : (
            <div className="size-12 rounded-lg flex items-center justify-center bg-muted text-muted-foreground">
              {m.kind === "song" ? <Music size={20} /> : <Mic size={20} />}
            </div>
          )}
          <div className="min-w-0">
            {/* The file's own name; songs show "Title" with the artist underneath. */}
            <p className="font-medium truncate">{(m.kind === "song" && m.title) || m.name}</p>
            <p className="text-sm text-muted-foreground truncate">
              {m.kind === "song" ? m.artist || "Song" : "Audio"}
            </p>
          </div>
        </div>
        <audio src={src} controls preload="metadata" className="w-full" aria-label={m.name} />
        <a href={`/s/${token}/d/${m.id}`} download className="mt-2 inline-flex items-center gap-1.5 text-xs text-muted-foreground underline-offset-2 hover:underline">
          <Download size={12} /> Download MP3
        </a>
      </div>
    );
  }
  return (
    <a href={src} download={m.name} className={box + " flex items-center gap-3 p-3 hover:bg-muted"}>
      <FileText size={20} className="shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{m.name}</span>
        <span className="block text-xs text-muted-foreground">{size(m.size)}</span>
      </span>
      <Download size={18} className="shrink-0 text-muted-foreground" />
    </a>
  );
}

export default async function PublicNotePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const note = await load(token);
  if (!note) notFound();

  return (
    <main className="mx-auto min-h-screen max-w-xl px-4 pb-16"
      style={{ paddingTop: "calc(var(--tt-top-inset) + 28px)" }}>
      <p className="text-xs uppercase tracking-[0.18em] text-muted-foreground">{label(note)} · Shared from Think Tank</p>
      <p className="mt-1 text-sm text-muted-foreground">{written(note.timestamp)}</p>

      {note.content && (
        <article className="mt-5 whitespace-pre-wrap break-words text-[17px] leading-relaxed">
          <Linked text={note.content} />
        </article>
      )}

      {note.media.length > 0 && (
        <div className="mt-6 space-y-3">
          {note.media.map((m) => <Attachment key={m.id} token={token} m={m} />)}
        </div>
      )}

      {note.thread.length > 0 && (
        <section aria-label="Thread" className="mt-8">
          <h2 className="text-xs uppercase tracking-[0.18em] text-muted-foreground">Thread</h2>
          <ol className="mt-3 space-y-3">
            {note.thread.map((t, i) => (
              <li key={i} className="border-l-2 border-border pl-3"
                style={{ marginLeft: `${Math.min(t.depth - 1, 4) * 14}px` }}>
                <p className="text-xs text-muted-foreground">{written(t.timestamp)}</p>
                <p className="mt-1 whitespace-pre-wrap break-words"><Linked text={t.content} /></p>
              </li>
            ))}
          </ol>
        </section>
      )}

      <div className="mt-10 border-t border-border pt-6">
        <SaveSharedNote token={token} />
      </div>
    </main>
  );
}
