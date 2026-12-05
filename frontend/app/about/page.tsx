import type { Metadata } from "next";
import Link from "next/link";
import { Camera, Keyboard, Mic, Pencil, Smile, Star, Play, Pause, Download, Music2 } from "lucide-react";
import { Phone, type Motion } from "./phone";
import { PROMPT_COUNT } from "./prompt-groups";
import styles from "./about.module.css";
import { BackButton } from "@/components/layout/back-button";
import { ThemeDock } from "@/components/theme/theme-dock";

// Public "what is this?" page, made to be sent to someone who has never seen the app.

export const metadata: Metadata = {
  title: "About Think Tank",
  description: "A quick, private place to capture ideas and come back to them.",
};

// Screenshots in public/shots are of a throwaway copy filled with made-up notes.
interface Shown {
  name: string;
  text: string;
  shots: string[];
  motion?: Motion;
}

// The ways in come first on the page: they're the point of the app.
const INPUTS: (Shown & { icon: typeof Mic })[] = [
  { icon: Keyboard, name: "Type it", text: "Open, write, save. No title or folder needed.", shots: ["type"] },
  { icon: Mic, name: "Say it", text: "Tap Voice, talk, tap Stop. Your voice memo is saved with the note.", shots: ["voice1", "voice2"], motion: "flip" },
  { icon: Pencil, name: "Sketch it", text: "Draw with a finger or Apple Pencil: pressure, highlighter, pinch to zoom.", shots: ["sketch"] },
  { icon: Camera, name: "Snap or film it", text: "Add photos or a video, with or without words.", shots: ["photo"] },
  { icon: Smile, name: "Log a mood", text: "No words needed: slide to how you feel.", shots: ["mood"] },
];

const MORE_INPUTS: [string, string][] = [
  ["Mix them", "One note can hold writing, photos, a sketch and a voice memo together."],
  ["Paste a link", "It shows up with a preview."],
  ["Attach files", "The File button takes music, your own mixes, PDFs, Markdown and other documents."],
  ["On a computer", "Drag images or video onto the page, or paste an image."],
  ["Skip a step", "On Android and desktop, long-press or right-click the installed app icon for New Idea, New Sketch or New Voice Memo."],
  ["Patchy signal", "Text notes are kept on your device and sent when the connection returns."],
];

const SECTIONS: { title: string; shown: Shown[]; more: [string, string][] }[] = [
  {
    title: "Build on an idea",
    shown: [{ name: "Threads", text: "Open any note and keep adding to it. Each reply shows how long after it came.", shots: ["thread"] }],
    more: [
      ["Stickers", "Open a note, tap the sticker button, and drop your own cut-outs anywhere on it. Add them from a photo or by pasting."],
      ["Reply to a reply", "Follow a side thought without losing the main one, and fold away what you're not reading."],
      ["Out of the way", "Replies stay inside their note. Your feed shows how many there are, and search still finds them."],
      ["Yours alone", "Sharing a note doesn't share its thread."],
      ["Where you were", "With Attach location on, each reply saves where you wrote it."],
    ],
  },
  {
    title: "Find things again",
    shown: [
      { name: "Your feed", text: "Notes grouped by day, with a flashback to this day in the past. Filter by type and star favourites.", shots: ["ideas"] },
      { name: "Search and tags", text: "Search your writing and narrow it down by tag, or tap Links to see only the notes you saved a link in.", shots: ["search"] },
    ],
    more: [
      ["Icons or a list", "Switch any Library tab to icons: album covers, pictures and previews in a grid."],
      ["Library", "Everything you've attached or linked, sorted by type: audio, YouTube, Spotify, links, video, images and files."],
      ["Listen straight through", "Library opens on your audio. Tap a song: its note opens, it plays, and the rest of the list follows. Back returns you to the same spot."],
      ["Search by type", "In Library, search within a type by file name, song or what you wrote."],
    ],
  },
  {
    title: "Look back",
    shown: [
      { name: "Rewind", text: "Swipe through old notes like reels, and reply to your past self. The reply joins that note's thread.", shots: ["reel1", "reel2", "reel3"], motion: "swipe" },
      { name: "Monthly Wrapped", text: "A story-style recap of your month.", shots: ["wrap1", "wrap2", "wrap3"], motion: "story" },
      { name: "Stats", text: "Your weekly writing streak and how much of a book you've written. Open it from the chart button at the top.", shots: ["stats"] },
      { name: "Charts", text: "Watch your mood and writing over time.", shots: ["charts"] },
      { name: "Time capsules", text: "Seal a written note that stays closed in the app until the date you pick.", shots: ["capsule"] },
    ],
    more: [],
  },
  {
    title: "Share and personalise",
    shown: [{ name: "Shared feed", text: "Notes are yours alone until you choose to share one.", shots: ["shared"] }],
    more: [
      ["Notifications", "Optional nudges through the free ntfy app. They never include your notes."],
      ["Make it yours", "Pick a theme, set a profile photo, and lock the app with Face ID."],
    ],
  },
];

const card = { backgroundColor: "var(--card)", border: "1px solid var(--border)" };

const MUSIC_POINTS: [string, string][] = [
  ["Paste a song link", "A YouTube, YouTube Music or Spotify link gets a Download button. A few seconds later the song is in the note, ready to play."],
  ["Unreleased tracks", "Keep the songs that aren't on any streaming service, right next to what you thought of them."],
  ["Made for your own mixes", "Attach each bounce to a note, write what changed, and star the version that works. Tags and search find any take months later."],
  ["Plays like a music app", "The player stays with you around the app, and keeps going with your phone locked, with lock screen and headphone controls."],
  ["Save anything to your phone", "Every photo, video, song and file has a Save button that sends it to Photos, Files or any other app."],
  ["Files ride along", "PDFs, Markdown, spreadsheets and other documents attach to a note and download when you need them."],
];

/** Static picture of a producer's note: two bounces of a mix, one playing. */
function MusicMock() {
  const row = (title: string, sub: string, playing: boolean, hue: number) => (
    <div className="flex items-center gap-3 rounded-xl p-2 pr-3"
      style={{ backgroundColor: playing ? "color-mix(in srgb, var(--foreground) 10%, var(--card))" : "var(--card)", border: "1px solid var(--border)" }}>
      <div className="w-11 h-11 rounded-[9px] flex items-center justify-center shrink-0"
        style={{ background: `linear-gradient(135deg, hsl(${hue} 55% 42%), hsl(${hue + 40} 60% 22%))` }}>
        <Music2 size={18} color="rgba(255,255,255,0.85)" aria-hidden />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold truncate">{title}</p>
        <p className="text-[11px] truncate" style={muted}>{sub}</p>
      </div>
      <span className="w-8 h-8 rounded-full flex items-center justify-center shrink-0"
        style={{ backgroundColor: "var(--foreground)", color: "var(--background)" }}>
        {playing ? <Pause size={13} fill="currentColor" strokeWidth={0} /> : <Play size={13} fill="currentColor" strokeWidth={0} />}
      </span>
    </div>
  );
  return (
    <div aria-hidden className="w-full max-w-[340px] shrink-0 rounded-[28px] p-4 space-y-2.5"
      style={{ ...card, boxShadow: "0 24px 60px -30px rgba(0,0,0,0.5)" }}>
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm leading-relaxed">Late night mix v4: vocals up 2 dB, tighter kick. This is the one.</p>
        <Star size={16} fill="#facc15" strokeWidth={0} className="shrink-0 mt-0.5" />
      </div>
      {row("late night (mix v4)", "Your mix · 8.4 MB", true, 280)}
      {row("late night (mix v3)", "Your mix · 8.1 MB", false, 200)}
      <div className="flex items-center gap-3 rounded-xl p-2 pr-2.5" style={card}>
        <div className="w-11 h-11 rounded-[9px] flex items-center justify-center shrink-0"
          style={{ backgroundColor: "color-mix(in srgb, var(--foreground) 8%, transparent)" }}>
          <Music2 size={18} aria-hidden />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">Song link</p>
          <p className="text-[11px]" style={muted}>Spotify · the reference track</p>
        </div>
        <span className="flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg"
          style={{ backgroundColor: "var(--foreground)", color: "var(--background)" }}>
          <Download size={14} /> Download
        </span>
      </div>
    </div>
  );
}
const muted = { color: "var(--muted-foreground)" };

function MoreList({ items }: { items: [string, string][] }) {
  if (items.length === 0) return null;
  return (
    <ul className="rounded-2xl p-5 space-y-3" style={card}>
      {items.map(([name, text]) => (
        <li key={name} className="text-sm">
          <span className="font-semibold">{name}. </span>
          <span style={muted}>{text}</span>
        </li>
      ))}
    </ul>
  );
}

function Screens({ shown }: { shown: (Shown & { icon?: typeof Mic })[] }) {
  return (
    <div className={styles.row}>
      {shown.map((f) => (
        <figure key={f.name} className={styles.card}>
          <Phone shots={f.shots} motion={f.motion} alt={`${f.name} screen`} />
          <figcaption className="mt-3 text-sm">
            <span className="flex items-center gap-1.5 font-semibold">
              {f.icon && <f.icon size={16} aria-hidden />}
              {f.name}
            </span>
            <span style={muted}>{f.text}</span>
          </figcaption>
        </figure>
      ))}
    </div>
  );
}

export default function AboutPage() {
  return (
    <main className="min-h-screen px-5 pb-12" style={{ backgroundColor: "var(--background)", color: "var(--foreground)", paddingTop: "calc(env(safe-area-inset-top) + 132px)" }}>
      <div className="mx-auto max-w-3xl space-y-10">
        <BackButton />
        <header className="text-center space-y-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icon-192.png" alt="" width={72} height={72} className="mx-auto rounded-2xl" />
          <h1 className="text-3xl font-bold">think tank</h1>
          <p style={muted}>
            Type it, say it, sketch it or snap it. Catch an idea before it&apos;s gone, then come back to it later.
          </p>
          <p className="text-xs" style={muted}>Pick a theme at the top to see the app in it.</p>
          <div className="flex flex-col sm:flex-row gap-3 justify-center pt-2">
            <Link href="/login" className="rounded-lg px-6 py-3 text-sm font-semibold"
              style={{ backgroundColor: "var(--primary)", color: "var(--primary-foreground)" }}>
              Sign in or sign up
            </Link>
            <Link href="/install" className="rounded-lg px-6 py-3 text-sm font-semibold" style={card}>
              Add to your phone
            </Link>
          </div>
        </header>

        <section className="space-y-3">
          <h2 className="text-2xl font-bold">Capture it your way</h2>
          <p className="text-sm" style={muted}>Tap <b>+</b> and use whichever is quickest right now.</p>
          <ul className="flex flex-wrap gap-2">
            {INPUTS.map((i) => (
              <li key={i.name} className="flex items-center gap-1.5 rounded-full px-3.5 py-2 text-sm font-semibold" style={card}>
                <i.icon size={16} aria-hidden /> {i.name}
              </li>
            ))}
          </ul>
          <Screens shown={INPUTS} />
          <MoreList items={MORE_INPUTS} />
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Stuck? Borrow a question</h2>
          <p className="text-sm" style={muted}>
            A prompt sits above the text box. Tap it to answer it, tap the dice for another, or ignore it.
            There are {PROMPT_COUNT}, and each comes up once before any repeats. Every one names where it comes from.
          </p>
          <div className="flex flex-col md:flex-row gap-5 items-center md:items-start">
            <div className="w-[230px] shrink-0">
              <Phone shots={["prompt1", "prompt2", "prompt3"]} motion="story" alt="Writing prompt with its source" />
            </div>
            <div className="space-y-3 w-full">
              <Link href="/about/prompts" className="inline-block rounded-lg px-5 py-3 text-sm font-semibold" style={card}>
                Read all {PROMPT_COUNT} prompts
              </Link>
              <p className="text-xs" style={muted}>These are writing prompts, not therapy or advice.</p>
            </div>
          </div>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Getting started</h2>
          <ol className="list-decimal pl-5 space-y-1.5 text-sm" style={muted}>
            <li>Tap <b>Sign in or sign up</b>, then <b>Continue with Google</b>.</li>
            <li>Follow the install steps to put Think Tank on your home screen. There&apos;s nothing to get from an app store.</li>
            <li>Open it from your home screen and tap <b>+</b> to write your first note.</li>
          </ol>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Keep your music with your ideas</h2>
          <p className="text-sm" style={muted}>
            Songs you love, tracks that aren&apos;t out yet, and every version of your own mixes, each one in the note
            that explains it. Tap play and keep writing.
          </p>
          <div className="flex flex-col md:flex-row gap-5 items-center md:items-start">
            <MusicMock />
            <div className="w-full"><MoreList items={MUSIC_POINTS} /></div>
          </div>
          <p className="text-xs" style={muted}>Song downloads are turned on for invited accounts, up to 15 a day.</p>
        </section>

        {SECTIONS.map((section) => (
          <section key={section.title} className="space-y-3">
            <h2 className="text-lg font-semibold">{section.title}</h2>
            <Screens shown={section.shown} />
            <MoreList items={section.more} />
          </section>
        ))}
        <p className="text-xs text-center" style={muted}>Screens show a demo account with made-up notes.</p>
      </div>
      <ThemeDock />
    </main>
  );
}
