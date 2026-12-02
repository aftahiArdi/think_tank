import { ArrowLeft } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Loading boundary for the shared-feed idea page.
 *
 * Same rationale as `app/ideas/[id]/loading.tsx`: `/feed/[ideaId]` is a dynamic
 * segment, and without a loading boundary the App Router prefetches nothing for
 * it (~225 byte empty payload), making every tap pay a full server round trip
 * before the first paint.
 *
 * Mirrors the real page's header exactly so the header does not shift when the
 * content swaps in.
 */
export default function FeedIdeaLoading() {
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
        {/* Author card */}
        <div
          className="flex items-center gap-3 px-4 py-3 rounded-2xl"
          style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
        >
          <Skeleton className="h-9 w-9 rounded-full shrink-0" />
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-3.5 w-24 rounded" />
            <Skeleton className="h-3 w-32 rounded" />
          </div>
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
