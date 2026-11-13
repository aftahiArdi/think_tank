"use client";

import { useEffect, useSyncExternalStore } from "react";
import { CloudOff, RefreshCw } from "lucide-react";
import {
  getOutbox,
  getServerOutbox,
  outboxPersistFailed,
  startOutboxSync,
  subscribeOutbox,
} from "@/lib/outbox-store";

function subscribeOnline(cb: () => void) {
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
}

/** Small pill, shown only when there is something to say: the phone is offline,
 *  or captures are still waiting to reach the server. Never blocks a tap. */
export function SyncStatus() {
  useEffect(() => {
    startOutboxSync();
    // Have the service worker (re)save the app shell while we have a connection,
    // so the next launch works with no signal at all.
    if (navigator.onLine && "serviceWorker" in navigator) {
      navigator.serviceWorker.ready
        .then((reg) => reg.active?.postMessage("warm-shell"))
        .catch(() => {});
    }
  }, []);
  const outbox = useSyncExternalStore(subscribeOutbox, getOutbox, getServerOutbox);
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);

  const waiting = outbox.filter((e) => e.status !== "rejected").length;

  // The one situation where a note is at risk: the phone refused to store it, so
  // it lives only in this open app until it reaches the server. Say so loudly.
  if (outboxPersistFailed() && waiting > 0) {
    return (
      <div
        className="fixed left-1/2 -translate-x-1/2 z-50 px-3 py-2 rounded-xl text-xs font-semibold text-center"
        style={{
          top: "calc(env(safe-area-inset-top) + 6px)",
          maxWidth: "calc(100vw - 24px)",
          backgroundColor: "#ef4444",
          color: "#fff",
        }}
        role="alert"
      >
        Phone storage is full — {waiting} {waiting === 1 ? "idea is" : "ideas are"} not saved yet.
        Keep this app open until {online ? "syncing finishes" : "you are back online"}.
      </div>
    );
  }
  if (online && waiting === 0) return null;

  const label = !online
    ? waiting > 0
      ? `Offline · ${waiting} waiting to sync`
      : "Offline · ideas save to this phone"
    : `Syncing ${waiting}…`;

  return (
    <div
      className="fixed left-1/2 -translate-x-1/2 z-50 flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-medium pointer-events-none whitespace-nowrap"
      style={{
        // Just above the bottom nav: clear of the header, the feed and the + button.
        bottom: "calc(env(safe-area-inset-bottom) + 88px)",
        backgroundColor: "var(--card)",
        color: "var(--muted-foreground)",
        border: "1px solid var(--border)",
      }}
      role="status"
    >
      {online ? <RefreshCw size={11} className="animate-spin" /> : <CloudOff size={11} />}
      {label}
    </div>
  );
}
