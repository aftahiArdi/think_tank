import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { Camera, Keyboard, Mic, Pencil, Smile } from "lucide-react";
import { Phone, type Motion } from "./phone";
import { PROMPT_COUNT } from "./prompt-groups";
import styles from "./about.module.css";
import { BackButton } from "@/components/layout/back-button";
import { ThemeDock } from "@/components/theme/theme-dock";

// Public "what is this?" page, made to be sent to someone who has never seen the app.

export const metadata: Metadata = {
  title: "About Think Tank",
  description: "A private catch-all for your thoughts and ideas. Capture anything, reflect with Rewind reels, sketch with Apple Pencil, and keep your links and media in one Library.",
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
  { icon: Pencil, name: "Sketch it", text: "Draw with your finger or Apple Pencil and save it in a note.", shots: ["sketch"] },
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
    more: [],
  },
  {
    title: "Look back",
    shown: [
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

const FEATURE_LINKS = [
  { id: "rewind", label: "Rewind reels" },
  { id: "sketch", label: "Apple Pencil" },
  { id: "youtube-audio", label: "YouTube audio" },
  { id: "library", label: "Library" },
];

const LIBRARY_SCREENS: Shown[] = [
  { name: "Cover view", text: "Browse album covers and previews in a grid. Tap a cover to open the item.", shots: ["library-icons"] },
  { name: "List view", text: "See titles, sizes and playback controls. Search for a file, song, or something you wrote in the original note.", shots: ["library"] },
];

const DOWNLOAD_STEPS = [
  { title: "Paste a link and tap Download", text: "Save a YouTube link in a note. Open the note and tap Download below the video preview.", shot: "youtube-download", alt: "YouTube video preview and the Download button beneath it" },
  { title: "Watch the download", text: "The progress bar shows how much audio has downloaded.", shot: "youtube-progress", alt: "Think Tank showing YouTube audio download progress at 64 percent" },
  { title: "Play it or save a copy", text: "The finished audio file stays in the note and appears in Library. Tap Play or use Save to send a copy to your device.", shot: "youtube-ready", alt: "Finished audio attachment with Play and Save controls" },
];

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

function Featured({ id, title, intro, visual, children }: {
  id: string;
  title: string;
  intro: string;
  visual: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={id + "-heading"} className="scroll-mt-36 space-y-3">
      <h2 id={id + "-heading"} className="text-2xl font-bold">{title}</h2>
      <p className="text-sm" style={muted}>{intro}</p>
      <div className="flex flex-col items-center gap-5 md:flex-row md:items-start">
        {visual}
        <div className="w-full space-y-3">{children}</div>
      </div>
    </section>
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
          <p className="mx-auto max-w-xl text-lg font-semibold">A private catch-all for your thoughts and a place to reflect.</p>
          <p className="mx-auto max-w-xl" style={muted}>
            Catch an idea, a passing feeling, a voice memo, a sketch or a link. Come back when you want to think it through.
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

        <nav aria-label="Featured tools" className="flex flex-wrap justify-center gap-2 pt-1">
          {FEATURE_LINKS.map(({ id, label }) => (
            <a key={id} href={"#" + id} className="rounded-full px-4 py-2 text-sm font-semibold hover:underline" style={card}>
              {label}
            </a>
          ))}
        </nav>

        <Featured
          id="rewind"
          title="Rewind your thoughts, reel by reel"
          intro="Swipe through your own past notes in a full-screen reel. See what was on your mind and how your thinking has changed."
          visual={<div className="w-[230px] shrink-0"><Phone shots={["reel1", "reel2", "reel3"]} motion="swipe" alt="Rewind reel showing an old note and the reply box" /></div>}
        >
          <MoreList items={[
            ["Reply to your past self", "Write a new perspective from the reel and it joins the original note's thread."],
            ["Pick up an old idea", "Open the full note when you want its context, attachments, and replies."],
          ]} />
        </Featured>

        <Featured
          id="sketch"
          title="Sketch with Apple Pencil"
          intro="Turn a thought into a sketch on your iPad with Apple Pencil support."
          visual={<div className="w-[230px] shrink-0"><Phone shots={["sketch"]} alt="Sketch canvas with a hand-drawn idea and drawing tools" /></div>}
        >
          <MoreList items={[
            ["Pressure-sensitive ink", "Press lightly for a fine line or harder for a bolder stroke."],
            ["Space to explore", "Pinch to zoom, mark up the canvas with a highlighter, and save the drawing right in a note."],
            ["Draw with your finger", "The same canvas works for a quick sketch on your phone."],
          ]} />
        </Featured>

        <section id="youtube-audio" aria-labelledby="youtube-heading" className="scroll-mt-36 space-y-3">
          <h2 id="youtube-heading" className="text-2xl font-bold">Download audio from YouTube</h2>
          <p className="text-sm" style={muted}>
            Save audio from YouTube or Spotify links as MP3 or M4A alongside your notes. For a playlist, open its track list and choose a song.
          </p>
          <ol className="grid gap-4 md:grid-cols-3">
            {DOWNLOAD_STEPS.map(({ title, text, shot, alt }, index) => (
              <li key={shot} className="space-y-2 rounded-2xl p-3.5" style={card}>
                <p className="text-sm font-semibold">{index + 1}. {title}</p>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={"/shots/" + shot + ".webp"} alt={alt} width={585} height={564}
                  loading="lazy" decoding="async" className="h-auto w-full rounded-xl border border-border" />
                <p className="text-sm" style={muted}>{text}</p>
              </li>
            ))}
          </ol>
          <p className="text-xs" style={muted}>Invited accounts can download up to 30 songs per day. MP3 is selected by default.</p>
        </section>

        <section id="library" aria-labelledby="library-heading" className="scroll-mt-36 space-y-3">
          <h2 id="library-heading" className="text-2xl font-bold">Your Library</h2>
          <p className="text-sm" style={muted}>
            Open Library to find the audio, links, videos, images, and files you&apos;ve saved. Pick a tab, then tap
            the view button next to Search to switch between covers and a list.
          </p>
          <Screens shown={LIBRARY_SCREENS} />
          <MoreList items={[
            ["Listen straight through", "Library opens on your audio. Tap a song to open its note and play through the list."],
            ["Find the original", "Open any attachment or link in the note where you saved it."],
          ]} />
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
