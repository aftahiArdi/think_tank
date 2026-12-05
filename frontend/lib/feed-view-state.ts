import type { DateRange } from "@/lib/api";
import type { TabName } from "@/components/layout/bottom-nav";
import type { Idea } from "@/lib/types";
import type { RewindItem } from "@/lib/api";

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
  /** What was open over the home screen, so Back returns to it. */
  rewind: { open: boolean; startId: number | null; deck: { items: RewindItem[]; index: number; exhausted: boolean } | null };
  wrapped: { open: boolean; month?: string; slide: number };
  settingsOpen: boolean;
  search: { query: string; tagId: number | null; linksOnly: boolean; matches: Idea[] };
  /** Scroll offset of the Search, Feed or Stats tab when it was left. */
  tabScrollY: number | null;
} = {
  tab: "ideas",
  range: null,
  viewMode: "today",
  mediaFilter: "all",
  visibleCount: null,
  scrollY: null,
  rewind: { open: false, startId: null, deck: null },
  wrapped: { open: false, slide: 0 },
  settingsOpen: false,
  search: { query: "", tagId: null, linksOnly: false, matches: [] },
  tabScrollY: null,
};
