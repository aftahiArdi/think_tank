import { ArrowLeft } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Loading boundary for the idea detail page.
 *
 * Load-bearing for navigation speed, not just cosmetics. `/ideas/[id]` is a
 * dynamic segment with no `generateStaticParams`, and the App Router does not
 * prefetch a dynamic route *at all* unless it has a loading boundary — the
 * prefetch was returning a ~220 byte empty payload, so every tap on a card paid
 * a full server round trip before painting anything.
 *
 * With this file, the prefetch covers layout → this boundary, so the shell
 * paints instantly and the page streams in behind it.
 *
 * Mirrors the real page's header exactly so the header does not shift when the
 * content swaps in.
 */
export default function IdeaLoading() {
  return (
    <div
      className="min-h-screen"
      style={{
        backgroundColor: "var(--background)",
        paddingBottom: "calc(env(safe-area-inset-bottom) + 48px)",
      }}
    >
      <header
        className="sticky top-0 z-40 flex items-center justify-between px-4"
        style={{
          backgroundColor: "var(--background)",
          borderBottom: "1px solid var(--border)",
          paddingTop: "calc(env(safe-area-inset-top) + 12px)",
          paddingBottom: 12,
        }}
      >
        <span
          className="flex items-center gap-1.5 text-sm font-medium"
          style={{ color: "var(--muted-foreground)" }}
        >
          <ArrowLeft size={16} />
          Back
        </span>
      </header>

      <div className="max-w-lg md:max-w-2xl mx-auto px-4 pt-5 space-y-4">
        {/* Timestamp card */}
        <div
          className="flex items-center gap-4 px-4 py-3 rounded-2xl"
          style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
        >
          <Skeleton className="h-4 w-28 rounded" />
          <Skeleton className="h-4 w-16 rounded" />
        </div>

        {/* Content card */}
        <div
          className="px-4 py-4 rounded-2xl space-y-2.5"
          style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
        >
          <Skeleton className="h-4 w-full rounded" />
          <Skeleton className="h-4 w-[94%] rounded" />
          <Skeleton className="h-4 w-[68%] rounded" />
        </div>
      </div>
    </div>
  );
}
