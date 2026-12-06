"use client";

import { useState } from "react";
import useSWR from "swr";
import { Check, Copy, Link2, Share, Unlink } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { createPublicLink, fetchPublicLink, revokePublicLink, type PublicLinkState } from "@/lib/api";
import { haptics } from "@/lib/haptics";

/** "Public link" for one note: make a link anyone can open, copy or send it,
 *  choose whether the thread goes with it, or stop sharing. */
export function PublicLinkDialog({ ideaId, open, onOpenChange }: {
  ideaId: number; open: boolean; onOpenChange: (open: boolean) => void;
}) {
  const key = open ? `public-link-${ideaId}` : null;
  const { data, mutate } = useSWR<PublicLinkState>(key, () => fetchPublicLink(ideaId));
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const link = data?.link ?? null;
  const hasThread = !!data?.has_thread;
  const url = link && typeof window !== "undefined" ? window.location.origin + link.path : "";

  async function run(fn: () => Promise<PublicLinkState>, ok?: string) {
    setBusy(true);
    try {
      await mutate(await fn(), { revalidate: false });
      if (ok) toast.success(ok);
    } catch {
      toast.error("Couldn't update the link. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      haptics.success();
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Couldn't copy. Press and hold the link to copy it.");
    }
  }

  async function share() {
    try { await navigator.share({ url }); } catch { /* cancelled */ }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Link2 size={18} /> Public link</DialogTitle>
          <DialogDescription>
            Anyone with the link can see this note&apos;s text, photos, videos, songs and files, without signing in.
            Your name and location are never shown.
          </DialogDescription>
        </DialogHeader>

        {!data ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : !data.allowed ? (
          <p className="text-sm">Public links are for members only.</p>
        ) : !link ? (
          <div className="space-y-3">
            {hasThread && (
              <ThreadSwitch checked={false} disabled={busy} label="Include the thread"
                onChange={(v) => run(() => createPublicLink(ideaId, v), "Link created")} />
            )}
            <button disabled={busy} onClick={() => run(() => createPublicLink(ideaId, false), "Link created")}
              className="w-full min-h-11 rounded-xl font-medium disabled:opacity-50"
              style={{ background: "var(--foreground)", color: "var(--background)" }}>
              Create link
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center gap-2 rounded-xl border border-border bg-card p-2 pl-3">
              <input readOnly value={url} aria-label="Link" onFocus={(e) => e.currentTarget.select()}
                className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
              <button onClick={copy} aria-label="Copy link"
                className="min-h-9 shrink-0 rounded-lg border border-border px-3 text-sm inline-flex items-center gap-1.5">
                {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copied" : "Copy"}
              </button>
            </div>
            {typeof navigator !== "undefined" && "share" in navigator && (
              <button onClick={share} className="w-full min-h-11 rounded-xl font-medium inline-flex items-center justify-center gap-2"
                style={{ background: "var(--foreground)", color: "var(--background)" }}>
                <Share size={16} /> Send…
              </button>
            )}
            {hasThread && (
              <ThreadSwitch checked={link.include_thread} disabled={busy}
                label={link.include_thread ? "Thread is included" : "Include the thread"}
                onChange={(v) => run(() => createPublicLink(ideaId, v), v ? "Thread added to the link" : "Thread removed from the link")} />
            )}
            <p className="text-xs text-muted-foreground">
              Opened {link.views} {link.views === 1 ? "time" : "times"}.
              {!link.include_thread && hasThread ? " Replies in the thread stay private." : ""}
            </p>
            <button disabled={busy} onClick={() => run(() => revokePublicLink(ideaId), "Stopped sharing")}
              className="w-full min-h-11 rounded-xl border border-border text-sm font-medium inline-flex items-center justify-center gap-2 disabled:opacity-50"
              style={{ color: "var(--destructive)" }}>
              <Unlink size={15} /> Stop sharing
            </button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ThreadSwitch({ checked, disabled, label, onChange }: {
  checked: boolean; disabled: boolean; label: string; onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex min-h-11 items-center justify-between gap-3 text-sm">
      <span>
        {label}
        <span className="block text-xs text-muted-foreground">The follow-ups you wrote under this note</span>
      </span>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled}
        onChange={(e) => onChange(e.currentTarget.checked)} className="size-5 accent-current" />
    </label>
  );
}
