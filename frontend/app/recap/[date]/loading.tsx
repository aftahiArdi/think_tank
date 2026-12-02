import { ArrowLeft, Sparkles, RefreshCw } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Loading boundary for the recap detail page.
 *
 * This file is load-bearing for navigation speed, not just cosmetics.
 * `/recap/[date]` is a dynamic segment with no `generateStaticParams`, so
 * Next.js treats it as a dynamic route. Per the App Router prefetch rules, a
 * dynamic route is NOT prefetched at all unless it has a loading boundary —
 * `<Link prefetch>` returned an empty payload, so every tap on a summary card
 * paid a full server round trip before painting a single pixel.
 *
 * With this file present, the prefetch covers layout → this boundary, so the
 * shell paints instantly on tap and the page streams in behind it.
 *
 * The markup below intentionally mirrors the real page's structure (same
 * header, same card, same 4-col stat grid) so there is no layout shift when
 * the actual content swaps in.
 */
export default function RecapLoading() {
  return (
    <div
      className="min-h-screen"
      style={{
        backgroundColor: "var(--background)",
        paddingBottom: "calc(env(safe-area-inset-bottom) + 40px)",
      }}
    >
      <header
        className="flex items-center justify-between px-4 sticky top-0 z-40"
        style={{
          backgroundColor: "var(--background)",
          paddingTop: "calc(env(safe-area-inset-top) + 12px)",
          paddingBottom: 12,
        }}
      >
        <div
          className="w-8 h-8 rounded-lg flex items-center justify-center"
          style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
        >
          <ArrowLeft size={16} style={{ color: "var(--muted-foreground)" }} />
        </div>
        <Skeleton className="h-4 w-32 rounded" />
        <div
          className="w-8 h-8 rounded-lg flex items-center justify-center"
          style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
        >
          <RefreshCw size={14} style={{ color: "var(--muted-foreground)" }} />
        </div>
      </header>

      <main className="px-4 pt-2 max-w-lg md:max-w-2xl mx-auto space-y-5">
        <div
          className="rounded-xl p-4"
          style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
        >
          <div
            className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest mb-2"
            style={{ color: "var(--muted-foreground)" }}
          >
            <Sparkles size={11} />
            Summary
          </div>
          <Skeleton className="h-20 w-full rounded-lg" />
        </div>

        <div>
          <h2
            className="text-[11px] font-bold uppercase tracking-widest mb-2"
            style={{ color: "var(--muted-foreground)" }}
          >
            Stats
          </h2>
          <div className="grid grid-cols-4 gap-2">
            {Array.from({ length: 7 }).map((_, i) => (
              <Skeleton key={i} className="h-[62px] w-full rounded-xl" />
            ))}
          </div>
        </div>
      </main>
    </div>
  );
}
