import type { Metadata } from "next";
import Link from "next/link";
import { Camera, Keyboard, Mic, Pencil, Smile } from "lucide-react";
import { Phone, type Motion } from "./phone";
import { PROMPT_COUNT } from "./prompt-groups";
import styles from "./about.module.css";
import { BackButton } from "@/components/layout/back-button";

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
  { icon: Pencil, name: "Sketch it", text: "Draw with your finger, with colours, an eraser and undo.", shots: ["sketch"] },
  { icon: Camera, name: "Snap or film it", text: "Add photos or a video, with or without words.", shots: ["photo"] },
  { icon: Smile, name: "Log a mood", text: "No words needed: slide to how you feel.", shots: ["mood"] },
];

const MORE_INPUTS: [string, string][] = [
  ["Mix them", "One note can hold writing, photos, a sketch and a voice memo together."],
  ["Paste a link", "It shows up with a preview."],
  ["On a computer", "Drag images or video onto the page, or paste an image."],
  ["Skip a step", "On Android and desktop, long-press or right-click the installed app icon for New Idea, New Sketch or New Voice Memo."],
  ["Patchy signal", "Text notes are kept on your device and sent when the connection returns."],
];

const SECTIONS: { title: string; shown: Shown[]; more: [string, string][] }[] = [
  {
    title: "Find things again",
    shown: [
      { name: "Your feed", text: "Notes grouped by day, with a flashback to this day in the past. Filter by type and star favourites.", shots: ["ideas"] },
      { name: "Search and tags", text: "Search your writing and narrow it down by tag.", shots: ["search"] },
    ],
    more: [],
  },
  {
    title: "Look back",
    shown: [
      { name: "Rewind", text: "Swipe through old notes like reels, and reply to your past self.", shots: ["reel1", "reel2", "reel3"], motion: "swipe" },
      { name: "Monthly Wrapped", text: "A story-style recap of your month.", shots: ["wrap1", "wrap2", "wrap3"], motion: "story" },
      { name: "Stats", text: "Your weekly writing streak and how much of a book you've written.", shots: ["stats"] },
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
    <main className="min-h-screen px-5 py-12" style={{ backgroundColor: "var(--background)", color: "var(--foreground)" }}>
      <div className="mx-auto max-w-3xl space-y-10">
        <BackButton />
        <header className="text-center space-y-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icon-192.png" alt="" width={72} height={72} className="mx-auto rounded-2xl" />
          <h1 className="text-3xl font-bold">think tank</h1>
          <p style={muted}>
            Type it, say it, sketch it or snap it. Catch an idea before it&apos;s gone, then come back to it later.
          </p>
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

        {SECTIONS.map((section) => (
          <section key={section.title} className="space-y-3">
            <h2 className="text-lg font-semibold">{section.title}</h2>
            <Screens shown={section.shown} />
            <MoreList items={section.more} />
          </section>
        ))}
        <p className="text-xs text-center" style={muted}>Screens show a demo account with made-up notes.</p>
      </div>
    </main>
  );
}
