"use client";

import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { goBack } from "@/lib/go-back";
import { useHydrated } from "@/lib/hooks/use-hydrated";

/** For pages reached from inside the app. Hidden when there's nothing to go back to. */
export function BackButton() {
  const router = useRouter();
  const hydrated = useHydrated();
  if (!hydrated || window.history.length < 2) return null;
  return (
    <button onClick={() => goBack(router)} className="flex items-center gap-1.5 min-h-11 text-sm font-medium"
      style={{ color: "var(--muted-foreground)", marginTop: "max(0px, calc(var(--tt-top-inset) - 36px))" }}>
      <ArrowLeft size={16} /> Back
    </button>
  );
}
