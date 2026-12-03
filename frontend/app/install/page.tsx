"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { BackButton } from "@/components/layout/back-button";

// "How to add Think Tank to your home screen". Public, so it can be sent to
// someone before they have signed in.

type Platform = "ios" | "android" | "desktop" | "installed";

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<unknown>;
}

function getPlatform(): Platform {
  const standalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (standalone) return "installed";
  const ua = navigator.userAgent;
  // iPadOS reports itself as a Mac; touch support tells them apart.
  if (/iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "ios";
  if (/Android/.test(ua)) return "android";
  return "desktop";
}

const STEPS: Record<Exclude<Platform, "installed">, [string, string][]> = {
  ios: [
    ["Open this page in ", "Safari"],
    ["Tap the Share button, the box with an arrow pointing up (you may need to tap ••• first): ", "Share"],
    ["Scroll down and tap ", "Add to Home Screen"],
    ["Tap ", "Add"],
  ],
  android: [
    ["Open this page in ", "Chrome"],
    ["Tap the menu in the top right: ", "⋮"],
    ["Tap ", "Add to Home screen"],
    ["Confirm with ", "Install"],
  ],
  desktop: [
    ["Open this page in ", "Chrome or Edge"],
    ["Find the icon in the address bar: ", "Install"],
    ["Click it and confirm with ", "Install"],
  ],
};

const noSubscribe = () => () => {};

export default function InstallPage() {
  // null during server render, where there is no browser to inspect.
  const platform = useSyncExternalStore<Platform | null>(noSubscribe, getPlatform, () => null);
  const [prompt, setPrompt] = useState<InstallPromptEvent | null>(null);

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setPrompt(e as InstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => window.removeEventListener("beforeinstallprompt", onPrompt);
  }, []);

  async function install() {
    if (!prompt) return;
    await prompt.prompt();
    await prompt.userChoice;
    setPrompt(null);
  }

  return (
    <div
      className="relative min-h-screen flex flex-col items-center justify-center gap-6 p-6"
      style={{ backgroundColor: "var(--background)", color: "var(--foreground)" }}
    >
      <div className="absolute left-5 top-2">
        <BackButton />
      </div>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/icon-192.png" alt="" width={64} height={64} className="rounded-2xl" />
      <div className="text-center">
        <h1 className="text-2xl font-bold">Install Think Tank</h1>
        <p className="text-sm mt-1" style={{ color: "var(--muted-foreground)" }}>
          {platform === "installed"
            ? "You're already using the installed app."
            : "Add it to your device so it opens like an app."}
        </p>
      </div>

      {platform && platform !== "installed" && (
        <ol
          className="w-full max-w-sm space-y-4 rounded-2xl p-5"
          style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
        >
          {STEPS[platform].map(([text, key], i) => (
            <li key={i} className="flex gap-3 text-sm">
              <span
                className="shrink-0 w-7 h-7 rounded-full font-bold flex items-center justify-center"
                style={{ backgroundColor: "var(--primary)", color: "var(--primary-foreground)" }}
              >
                {i + 1}
              </span>
              <span className="pt-1">
                {text}
                <strong>{key}</strong>
              </span>
            </li>
          ))}
        </ol>
      )}

      {prompt && (
        <Button onClick={install} className="w-full max-w-sm">
          Install now
        </Button>
      )}

      <Link href="/about" className="text-sm underline" style={{ color: "var(--muted-foreground)" }}>
        What is Think Tank?
      </Link>

      <Link href="/" className="text-sm underline" style={{ color: "var(--muted-foreground)" }}>
        {platform === "installed" ? "Open Think Tank" : "Skip, use it in the browser"}
      </Link>
    </div>
  );
}
