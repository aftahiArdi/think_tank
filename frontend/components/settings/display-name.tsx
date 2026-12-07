"use client";

import { useState } from "react";
import { mutate } from "swr";
import { toast } from "sonner";
import { saveDisplayName, type Profile } from "@/lib/api";

const MAX = 30;

function day(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { month: "long", day: "numeric" });
}

/** The name others see on the feed and leaderboard. The username (sign-in name)
 *  never changes; this can, once every 30 days. */
export function DisplayName({
  username,
  profile,
  onSaved,
}: {
  username: string;
  profile: Profile | null;
  onSaved: (p: Pick<Profile, "display_name" | "display_name_next_change">) => void;
}) {
  const shown = profile?.display_name || username;
  const locked = profile?.display_name_next_change ?? null;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(shown);
  const [saving, setSaving] = useState(false);

  async function save() {
    const next = value.trim();
    if (next === shown) {
      setEditing(false);
      return;
    }
    if (!window.confirm(`Show "${next || username}" on the feed? You can change it again in 30 days.`)) return;
    setSaving(true);
    try {
      const result = await saveDisplayName(next);
      onSaved(result);
      setEditing(false);
      // Posts and the leaderboard carry the name: fetch them again.
      void mutate((key) => key === "feed" || key === "feed-starred" || key === "leaderboard");
      toast.success("Name updated");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't change your name");
    } finally {
      setSaving(false);
    }
  }

  if (editing) {
    return (
      <form
        className="w-full flex flex-col items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <input
          autoFocus
          value={value}
          maxLength={MAX}
          onChange={(e) => setValue(e.target.value)}
          placeholder={username}
          aria-label="Name shown on the feed"
          className="w-full max-w-[240px] rounded-lg px-3 py-2 text-base text-center outline-none"
          style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)", color: "var(--foreground)" }}
        />
        <div className="flex gap-4 text-sm">
          <button type="button" onClick={() => setEditing(false)} style={{ color: "var(--muted-foreground)" }}>
            Cancel
          </button>
          <button type="submit" disabled={saving} className="font-semibold" style={{ color: "var(--foreground)" }}>
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
        <p className="text-[11px] text-center" style={{ color: "var(--muted-foreground)" }}>
          Shown on the feed. Leave empty to use {username}. You sign in as {username} either way.
        </p>
      </form>
    );
  }

  return (
    <div className="flex flex-col items-center gap-0.5">
      <p className="text-sm font-semibold" style={{ color: "var(--foreground)" }}>{shown}</p>
      {shown !== username && (
        <p className="text-[11px]" style={{ color: "var(--muted-foreground)" }}>signs in as {username}</p>
      )}
      {profile &&
        (locked ? (
          <p className="text-[11px]" style={{ color: "var(--muted-foreground)" }}>
            You can change your name again on {day(locked)}
          </p>
        ) : (
          <button
            onClick={() => {
              setValue(shown);
              setEditing(true);
            }}
            className="text-[11px] underline py-1"
            style={{ color: "var(--muted-foreground)" }}
          >
            Change name
          </button>
        ))}
    </div>
  );
}
