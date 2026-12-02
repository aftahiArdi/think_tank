"use client";

import { useState } from "react";
import useSWR from "swr";
import { toast } from "sonner";
import { Bell, Copy, Check } from "lucide-react";
import { fetchNotifySettings, saveNotifySettings, testNotify, type NotifySettings } from "@/lib/api";

// Push notifications through ntfy (free app, iOS/Android). Each person gets a
// long random topic; the server sends only nudges, never note text.
export function NotifySettingsPanel() {
  const { data, mutate } = useSWR("notify-settings", fetchNotifySettings);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const save = async (body: Parameters<typeof saveNotifySettings>[0]) => {
    setBusy(true);
    try {
      const next: NotifySettings = await saveNotifySettings(body);
      await mutate(next, { revalidate: false });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't save");
    } finally {
      setBusy(false);
    }
  };

  const label = <p className="text-[11px] uppercase tracking-wider mb-2" style={{ color: "var(--muted-foreground)" }}>Notifications</p>;
  if (!data) return <div>{label}</div>;

  const host = data.server.replace(/^https?:\/\//, "");
  const url = `${data.server}/${data.topic}`;

  if (!data.topic) {
    return (
      <div>
        {label}
        <div className="rounded-xl p-3 space-y-2" style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}>
          <p className="text-xs" style={{ color: "var(--muted-foreground)" }}>
            Get a ping when a time capsule opens, and once a day if you haven&apos;t written yet.
            Uses the free <span style={{ color: "var(--foreground)" }}>ntfy</span> app. Notifications never include your notes.
          </p>
          <button onClick={() => save({ generate: true })} disabled={busy}
            className="w-full py-2.5 rounded-lg text-sm font-semibold flex items-center justify-center gap-2"
            style={{ backgroundColor: "var(--foreground)", color: "var(--background)" }}>
            <Bell size={14} /> Turn on
          </button>
        </div>
      </div>
    );
  }

  return (
    <div>
      {label}
      <div className="rounded-xl p-3 space-y-3" style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}>
        <ol className="text-xs space-y-1.5 list-decimal pl-4" style={{ color: "var(--muted-foreground)" }}>
          <li>
            Install <a href="https://docs.ntfy.sh/subscribe/phone/" target="_blank" rel="noreferrer"
              className="underline" style={{ color: "var(--foreground)" }}>ntfy</a> (App Store / Play Store) and allow notifications.
          </li>
          <li>Tap <b style={{ color: "var(--foreground)" }}>+</b>, paste this topic, keep the server as {host}, and Subscribe:</li>
        </ol>
        <div className="flex items-center gap-2">
          <code className="flex-1 min-w-0 truncate rounded-lg px-2.5 py-2 text-[12px]"
            style={{ backgroundColor: "var(--muted)", color: "var(--foreground)" }}>{data.topic}</code>
          <button aria-label="Copy topic"
            onClick={() => { void navigator.clipboard.writeText(data.topic!); setCopied(true); setTimeout(() => setCopied(false), 1500); }}
            className="w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0"
            style={{ backgroundColor: "var(--muted)", color: "var(--foreground)" }}>
            {copied ? <Check size={14} /> : <Copy size={14} />}
          </button>
        </div>
        <p className="text-[11px]" style={{ color: "var(--muted-foreground)" }}>
          On a computer you can also open <a href={url} target="_blank" rel="noreferrer" className="underline">{host}/{data.topic!.slice(0, 8)}…</a>. Keep the topic private: anyone with it could read your nudges.
        </p>
        <label className="flex items-center justify-between gap-3 text-sm" style={{ color: "var(--foreground)" }}>
          <span>
            Daily nudge
            <span className="block text-[11px]" style={{ color: "var(--muted-foreground)" }}>only if you haven&apos;t written that day</span>
          </span>
          <input type="checkbox" checked={data.remind} disabled={busy}
            onChange={(e) => save({ remind: e.target.checked })} className="w-5 h-5 accent-current" />
        </label>
        {data.remind && (
          <label className="flex items-center justify-between gap-3 text-sm" style={{ color: "var(--foreground)" }}>
            <span>
              Nudge time
              <span className="block text-[11px]" style={{ color: "var(--muted-foreground)" }}>Vancouver time</span>
            </span>
            <select
              value={data.remind_hour ?? ""}
              disabled={busy}
              onChange={(e) => save({ remind_hour: e.target.value === "" ? null : Number(e.target.value) })}
              className="rounded-lg px-2 py-1.5 text-sm"
              style={{ backgroundColor: "var(--muted)", color: "var(--foreground)" }}
            >
              <option value="">When I usually write</option>
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {h === 0 ? "12 am" : h < 12 ? `${h} am` : h === 12 ? "12 pm" : `${h - 12} pm`}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="flex gap-2">
          <button disabled={busy}
            onClick={async () => {
              try { await testNotify(); toast.success("Sent. Check your phone"); }
              catch (e) { toast.error(e instanceof Error ? e.message : "Failed"); }
            }}
            className="flex-1 py-2 rounded-lg text-xs font-semibold"
            style={{ backgroundColor: "var(--foreground)", color: "var(--background)" }}>
            Send a test
          </button>
          <button disabled={busy} onClick={() => save({ topic: null })}
            className="flex-1 py-2 rounded-lg text-xs font-semibold"
            style={{ backgroundColor: "var(--muted)", color: "var(--muted-foreground)" }}>
            Turn off
          </button>
        </div>
      </div>
    </div>
  );
}
