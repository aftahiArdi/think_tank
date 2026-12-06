"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { BookmarkPlus, Check } from "lucide-react";
import { toast } from "sonner";
import { rememberPendingSave, savePublicNote, takePendingSave } from "@/lib/pending-save";

/** Button on a shared link's page: copy this note into my own notes. */
export function SaveSharedNote({ token }: { token: string }) {
  const [state, setState] = useState<"idle" | "busy" | number>("idle");

  async function save() {
    setState("busy");
    const r = await savePublicNote(token);
    if (r === "signin") {
      rememberPendingSave(token);
      window.location.href = "/login";
      return;
    }
    if (r === "error") {
      setState("idle");
      toast.error("Couldn't save it. Try again.");
      return;
    }
    setState(r.id);
  }

  if (typeof state === "number") {
    return (
      <a href={`/ideas/${state}`} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-border px-4 text-sm font-medium">
        <Check size={16} /> Saved · Open in my notes
      </a>
    );
  }
  return (
    <button onClick={save} disabled={state === "busy"}
      className="inline-flex min-h-11 items-center gap-2 rounded-xl px-4 text-sm font-medium disabled:opacity-60"
      style={{ background: "var(--foreground)", color: "var(--background)" }}>
      <BookmarkPlus size={16} /> {state === "busy" ? "Saving…" : "Save to my Think Tank"}
    </button>
  );
}

/** Mounted app-wide: finishes a save that was waiting on sign-in. */
export function PendingSaveRunner() {
  const pathname = usePathname();
  const router = useRouter();
  useEffect(() => {
    if (pathname === "/login" || pathname.startsWith("/s/") || pathname === "/install") return;
    const token = takePendingSave();
    if (!token) return;
    savePublicNote(token).then((r) => {
      if (typeof r === "object") {
        toast.success(r.already ? "You'd already saved this note" : "Saved to your notes");
        router.push(`/ideas/${r.id}`);
      } else if (r === "error") {
        toast.error("Couldn't save the shared note. Open the link again to retry.");
      }
    });
  }, [pathname, router]);
  return null;
}
