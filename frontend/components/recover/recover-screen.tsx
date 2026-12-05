"use client";

// Replaces Next's "This page couldn't load": drops any saved app files that may
// be broken and reloads by itself. Inline styles only, because the stylesheet
// may be one of the things that failed to load.
import { useEffect, useState } from "react";
import { planRecovery } from "@/lib/recover";

const KEY = "tt-recover";

async function hardReload() {
  try {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n.startsWith("tt-static") || n.startsWith("tt-shell")).map((n) => caches.delete(n)));
  } catch { /* no Cache API */ }
  location.reload();
}

export function RecoverScreen({ error }: { error: unknown }) {
  const [waiting, setWaiting] = useState(true);

  useEffect(() => {
    console.error(error);
    // Offline: reloading (and emptying the saved app) would only make it worse.
    if (!navigator.onLine) {
      const back = () => location.reload();
      window.addEventListener("online", back);
      return () => window.removeEventListener("online", back);
    }
    let saved: string | null = null;
    try { saved = sessionStorage.getItem(KEY); } catch { /* private mode */ }
    const plan = planRecovery(saved, Date.now());
    let stored = false;
    const timer = setTimeout(() => {
      try { sessionStorage.setItem(KEY, plan.save); stored = true; } catch { /* private mode */ }
      // Without somewhere to count attempts, don't reload on our own: it could loop.
      if (plan.delayMs !== null && stored) void hardReload();
      else setWaiting(false);
    }, plan.delayMs ?? 0);
    return () => clearTimeout(timer);
  }, [error]);

  return (
    <div style={{ minHeight: "100dvh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 16, padding: 24, textAlign: "center", fontFamily: "system-ui, sans-serif", background: "#0a0a0a", color: "#fafafa" }}>
      <p style={{ fontSize: 17, fontWeight: 600, margin: 0 }}>{waiting ? "One moment…" : "Still not loading"}</p>
      <p style={{ fontSize: 14, opacity: 0.7, margin: 0 }}>Your notes are safe. {waiting ? "Reconnecting." : "Check your connection, then try again."}</p>
      <button type="button" onClick={() => void hardReload()}
        style={{ padding: "12px 24px", borderRadius: 12, border: 0, fontSize: 15, fontWeight: 600, background: "#fafafa", color: "#0a0a0a" }}>
        Try again
      </button>
    </div>
  );
}
