import type { DateRange } from "@/lib/api";
import type { TabName } from "@/components/layout/bottom-nav";

/**
 * Home-screen view state that must survive a round trip to /ideas/[id].
 *
 * The home page unmounts when you open an idea, so plain useState resets on the
 * way back — Today/All, the media filter, how many cards were rendered and the
 * scroll offset were all lost, dumping the user at the top. Module-level means
 * it lives for the JS session (survives client-side navigation) and resets on a
 * real reload / PWA relaunch, which is when starting fresh is expected.
 */
export const feedViewState: {
  tab: TabName;
  range: DateRange | null;
  viewMode: "today" | "all" | "range" | "starred";
  mediaFilter: "all" | "text" | "image" | "sketch" | "video" | "audio";
  visibleCount: number | null;
  /** Scroll offset captured when leaving for an idea; consumed on return. */
  scrollY: number | null;
} = {
  tab: "ideas",
  range: null,
  viewMode: "today",
  mediaFilter: "all",
  visibleCount: null,
  scrollY: null,
};
