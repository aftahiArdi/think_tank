"use client";

import { Mail } from "lucide-react";
import { IconBadge } from "@/components/ui/icon-badge";
import { useState, useRef, useEffect, useMemo } from "react";
import useSWR from "swr";
import dynamic from "next/dynamic";
import Link from "next/link";
import { fetchStarredIdeas } from "@/lib/api";
import { Header } from "@/components/layout/header";
import { BottomNav, type TabName } from "@/components/layout/bottom-nav";
import { IdeaFeed, type StarredExtra } from "@/components/ideas/idea-feed";
import { IdeaCard } from "@/components/ideas/idea-card";
import { CaptureSheet, CAPTURE_OPEN_KEY, hasCaptureDraft } from "@/components/ideas/capture-sheet";
import { WriteRoom, DESKTOP_QUERY } from "@/components/ideas/write-room";
import { clearPendingReply, pendingReplyId } from "@/lib/reply-draft";
import { refreshDeviceTokenDaily } from "@/lib/device-token";
import { SearchBar } from "@/components/search/search-bar";
import { TagChips } from "@/components/tags/tag-chips";
import { SearchResults } from "@/components/search/search-results";
import { LinksChip } from "@/components/search/links-chip";
import { FeedPostCard } from "@/components/feed/feed-post-card";
import { AvatarCircle } from "@/components/feed/avatar-circle";
import { useStarredFeedPosts } from "@/lib/hooks/use-feed";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { BiometricToggle } from "@/components/auth/biometric-toggle";
import { LocationToggle } from "@/components/location/location-toggle";
import { GoogleLink } from "@/components/settings/google-link";
import { NotifySettingsPanel } from "@/components/settings/notify-settings";
import { fetchCapsules } from "@/lib/api";
import { prettyDay } from "@/lib/capsule";
import { useIdeas } from "@/lib/hooks/use-ideas";
import { useIdeasRange } from "@/lib/hooks/use-ideas-range";
import type { DateRange } from "@/lib/api";
import { feedViewState } from "@/lib/feed-view-state";
import { useSearch } from "@/lib/hooks/use-search";
import { getCurrentUsername } from "@/lib/biometric";
import { lockPending } from "@/components/auth/biometric-gate";
import { fetchProfile, uploadAvatar, type Profile } from "@/lib/api";
import { DisplayName } from "@/components/settings/display-name";
import { toast } from "sonner";
import { onReflect } from "@/lib/reflect-events";
import { randomPrompt } from "@/lib/prompts";
import { trackView } from "@/lib/track-view";

// Everything not on screen at launch is split out of the startup bundle and
// fetched the first time it's opened (sheets, secondary tabs, settings).
const SketchPad = dynamic(() => import("@/components/sketch/sketch-pad").then((m) => m.SketchPad), { ssr: false });
const LibraryView = dynamic(() => import("@/components/library/library-view").then((m) => m.LibraryView), { ssr: false });
const StatsView = dynamic(() => import("@/components/stats/stats-view").then((m) => m.StatsView), { ssr: false });
const FeedView = dynamic(() => import("@/components/feed/feed-view").then((m) => m.FeedView), { ssr: false });
const MoodSheet = dynamic(() => import("@/components/mood/mood-sheet").then((m) => m.MoodSheet), { ssr: false });
const DateRangeSheet = dynamic(() => import("@/components/ideas/date-range-sheet").then((m) => m.DateRangeSheet), { ssr: false });
const TagManager = dynamic(() => import("@/components/tags/tag-manager").then((m) => m.TagManager), { ssr: false });
const Rewind = dynamic(() => import("@/components/reflect/rewind").then((m) => m.Rewind), { ssr: false });
const Wrapped = dynamic(() => import("@/components/reflect/wrapped").then((m) => m.Wrapped), { ssr: false });
const ThemeSelector = dynamic(() => import("@/components/theme/theme-selector").then((m) => m.ThemeSelector), { ssr: false });

export function HomeClient() {
  const [activeTab, setActiveTab] = useState<TabName>(() => feedViewState.tab);
  useEffect(() => { feedViewState.tab = activeTab; }, [activeTab]);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [writeOpen, setWriteOpen] = useState(false);
  const [autoRecord, setAutoRecord] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(() => feedViewState.settingsOpen);
  const [moodOpen, setMoodOpen] = useState(false);
  const [sketchOpen, setSketchOpen] = useState(false);
  const [sketchBlob, setSketchBlob] = useState<Blob | null>(null);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [feedMode, setFeedMode] = useState(() => feedViewState.viewMode);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const [rewindOpen, setRewindOpen] = useState(() => feedViewState.rewind.open);
  const [rewindStart, setRewindStart] = useState<number | null>(() => feedViewState.rewind.startId);
  // Opened-but-unread time capsules (also opens any that are due).
  const { data: capsules } = useSWR("capsules", fetchCapsules);
  const [wrapped, setWrapped] = useState<{ open: boolean; month?: string }>(() => feedViewState.wrapped);

  // Remember what's open over the home screen, so Back from a note returns to it.
  useEffect(() => {
    feedViewState.settingsOpen = settingsOpen;
    feedViewState.rewind.open = rewindOpen;
    feedViewState.rewind.startId = rewindStart;
    feedViewState.wrapped = { ...wrapped, slide: wrapped.open ? feedViewState.wrapped.slide : 0 };
  }, [settingsOpen, rewindOpen, rewindStart, wrapped]);

  // Same for the scroll position of the other tabs (the notes list has its own).
  useEffect(() => {
    let atLastTap: number | null = null;
    const note = () => { atLastTap = window.scrollY; };
    document.addEventListener("click", note, true);
    const target = feedViewState.tab === "ideas" ? null : feedViewState.tabScrollY;
    feedViewState.tabScrollY = null;
    let frame = 0;
    if (target) {
      // The tab's content arrives a moment later; wait until it's tall enough.
      const until = performance.now() + 2000;
      const restore = () => {
        const room = document.documentElement.scrollHeight - window.innerHeight;
        if (room >= target || performance.now() > until) window.scrollTo(0, target);
        else frame = requestAnimationFrame(restore);
      };
      frame = requestAnimationFrame(restore);
    }
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("click", note, true);
      feedViewState.tabScrollY = atLastTap;
    };
  }, []);
  const [capturePrompt, setCapturePrompt] = useState<string | null>(null);

  // Rewind / Wrapped / prompted capture can be opened from anywhere (feed card,
  // stats screen, Wrapped's last slide) through lib/reflect-events.
  useEffect(() => onReflect((e) => {
    if (e.type === "rewind") setRewindOpen(true);
    else if (e.type === "wrapped") { setWrapped({ open: true, month: e.month }); }
    else if (e.type === "capture") {
      setRewindOpen(false);
      setCapturePrompt(e.prompt ?? null);
      setCaptureOpen(true);
    }
  }), []);

  // Keep this device's sign-in backup fresh (see lib/device-token.ts).
  useEffect(() => { void refreshDeviceTokenDaily(); }, []);

  // Outcome of "Connect your Google account", reported once.
  useEffect(() => {
    if (lockPending()) return;
    const params = new URLSearchParams(window.location.search);
    const result = params.get("google");
    if (!result) return;
    if (result === "linked") toast.success("Google account connected");
    else toast.error(result === "google_taken" ? "That Google account is linked to someone else" : "Couldn't connect Google");
    params.delete("google");
    window.history.replaceState(null, "", window.location.pathname + (params.toString() ? `?${params}` : ""));
  }, []);

  // If the app was closed/reloaded while you were writing, reopen what you
  // were writing: the capture sheet, or Rewind on the note you were replying to.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get("capture") || q.get("rewind")) return;
    // localStorage is only readable after hydration, so this runs once on mount.
    /* eslint-disable react-hooks/set-state-in-effect */
    try {
      if (localStorage.getItem(CAPTURE_OPEN_KEY) && hasCaptureDraft()) setCaptureOpen(true);
      else {
        const id = pendingReplyId();
        if (id != null) {
          setRewindStart(id);
          setRewindOpen(true);
        }
      }
    } catch {
      /* storage unavailable */
    }
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  // PWA home-screen shortcuts (manifest.json `shortcuts`) launch the app with
  // ?capture=text|sketch|voice. Handle those on mount, then strip the query
  // so a reload doesn't re-trigger the sheet.
  useEffect(() => {
    if (typeof window === "undefined" || lockPending()) return;
    const params = new URLSearchParams(window.location.search);
    // ?rewind=1 (from a "time capsule opened" notification) opens Rewind,
    // which leads with the capsule.
    if (params.get("rewind")) {
      setRewindOpen(true);
      params.delete("rewind");
      window.history.replaceState(null, "", window.location.pathname + (params.toString() ? `?${params}` : ""));
      return;
    }
    const capture = params.get("capture");
    if (!capture) return;
    // ?capture=text&prompt=today opens with today's reflection prompt chosen
    // (handy for an iOS Shortcut or home-screen bookmark).
    const promptParam = params.get("prompt");
    if (promptParam) setCapturePrompt(promptParam === "today" ? randomPrompt().text : promptParam.slice(0, 500));
    params.delete("prompt");
    if (capture === "text") {
      setCaptureOpen(true);
    } else if (capture === "sketch") {
      setSketchOpen(true);
    } else if (capture === "voice") {
      setAutoRecord(true);
      setCaptureOpen(true);
    }
    params.delete("capture");
    const clean = window.location.pathname + (params.toString() ? `?${params}` : "");
    window.history.replaceState(null, "", clean);
  }, []);

  // Desktop keyboard shortcuts: N = new idea, W = distraction-free writing, / = search, 1–5 = tabs, S = stats.
  // Ignored while typing or while any sheet/dialog is open.
  // Anonymous visit count for the admin console: which screen is in front.
  useEffect(() => {
    trackView(wrapped.open ? "wrapped" : rewindOpen ? "rewind" : activeTab);
  }, [activeTab, rewindOpen, wrapped.open]);

  const overlayOpen = captureOpen || writeOpen || sketchOpen || settingsOpen || moodOpen || rewindOpen || wrapped.open;
  useEffect(() => {
    if (overlayOpen) return;
    const TAB_KEYS: TabName[] = ["ideas", "search", "feed", "library", "rewind"];
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        setCaptureOpen(true);
      } else if ((e.key === "w" || e.key === "W") && window.matchMedia(DESKTOP_QUERY).matches) {
        e.preventDefault();
        setWriteOpen(true);
      } else if (e.key === "/") {
        e.preventDefault();
        setActiveTab("search");
        requestAnimationFrame(() =>
          document.querySelector<HTMLInputElement>('input[type="search"]')?.focus());
      } else if (e.key === "s" || e.key === "S") {
        setActiveTab("stats");
      } else if (/^[1-5]$/.test(e.key)) {
        const tab = TAB_KEYS[Number(e.key) - 1];
        if (tab === "rewind") setRewindOpen(true);
        else setActiveTab(tab);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [overlayOpen]);

  // Tapping the tab you're already on scrolls back to the top (iOS convention).
  const handleTabChange = (tab: TabName) => {
    // Rewind is full-screen, like a reel: it opens over whatever tab you're on.
    if (tab === "rewind") {
      setRewindOpen(true);
      return;
    }
    if (tab === activeTab) {
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    setActiveTab(tab);
    window.scrollTo(0, 0);
  };

  const username = getCurrentUsername() ?? "";

  const { ideas, total, isLoading, mutate, addIdea, removeIdea, patchIdea, starIdea, loadMore, hasMore } = useIdeas();

  // Date-range view. `range` is null in the normal Today/All feed; when set, the
  // feed reads from its own server-filtered hook instead of the main one.
  const [range, setRange] = useState<DateRange | null>(() => feedViewState.range);
  useEffect(() => { feedViewState.range = range; }, [range]);
  const [rangeSheetOpen, setRangeSheetOpen] = useState(false);
  const rangeFeed = useIdeasRange(range);

  const feedIdeas = range ? rangeFeed.ideas : ideas;
  const feedLoading = range ? rangeFeed.isLoading : isLoading;
  const feedRefresh = range ? rangeFeed.mutate : mutate;
  const feedStar = range ? rangeFeed.starIdea : starIdea;
  const feedLoadMore = range ? rangeFeed.loadMore : loadMore;
  const feedHasMore = range ? rangeFeed.hasMore : hasMore;

  // Search always works against the unfiltered feed — narrowing the date window
  // shouldn't silently narrow search results too.
  const search = useSearch();
  const { posts: starredFeedPosts, unstarPost } = useStarredFeedPosts();

  // Starred ideas come from their own endpoint so the tab covers the user's full
  // history, not just the currently-paginated feed. Only fetched when the starred
  // tab is opened to keep cold-start cost off the main feed.
  const { data: starredResp, mutate: mutateStarred } = useSWR(
    activeTab === "ideas" && feedMode === "starred" ? "starred-ideas" : null,
    () => fetchStarredIdeas(),
  );
  // Timestamps are stored as "YYYY-MM-DD HH:MM:SS" — lexicographic compare matches chronological.
  // Newest star first; stars from before starred_at existed sort by when the note was written.
  const starredIdeas = useMemo(
    () => (starredResp
      ? [...starredResp.ideas].sort((a, b) =>
          (b.starred_at ?? b.timestamp).localeCompare(a.starred_at ?? a.timestamp))
      : undefined),
    [starredResp],
  );
  // Posts saved from the shared feed join the same Starred list, by when they were starred.
  const starredExtras = useMemo<StarredExtra[]>(
    () => starredFeedPosts.map((post) => ({
      key: `post-${post.id}`,
      at: post.starred_at ?? post.shared_at,
      node: <FeedPostCard post={post} onUnstar={() => unstarPost(post.idea_id)} />,
    })),
    [starredFeedPosts, unstarPost],
  );

  // A new idea is stamped today, so it would be invisible inside a past range.
  // Drop back to the normal feed so the capture is actually seen.
  const handleAdd: typeof addIdea = (content, categoryId, location, tags, extras) => {
    setRange(null);
    return addIdea(content, categoryId, location, tags, extras);
  };

  const handleStarFromStarredTab = async (id: number, starred: boolean) => {
    // Optimistically drop the idea from the starred list on unstar, then fall
    // through to the shared starIdea which updates the main feed cache.
    if (!starred) {
      void mutateStarred(
        (current) => ({ ideas: (current?.ideas ?? []).filter(i => i.id !== id) }),
        { revalidate: false },
      );
    }
    await feedStar(id, starred);
  };

  // Fetch profile when settings opens
  useEffect(() => {
    if (settingsOpen) {
      fetchProfile()
        .then((p) => {
          setAvatarUrl(p.avatar_url);
          setProfile(p);
        })
        .catch(() => {});
    }
  }, [settingsOpen]);

  const handleAvatarChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const localUrl = URL.createObjectURL(file);
    setAvatarUrl(localUrl);
    try {
      const result = await uploadAvatar(file);
      setAvatarUrl(result.avatar_url);
    } catch (err) {
      toast.error(`Couldn't add that photo: ${err instanceof Error ? err.message : "unknown error"}`);
      setAvatarUrl(null);
    }
  };

  return (
    <div className="min-h-screen" style={{ backgroundColor: "var(--background)", paddingBottom: "calc(env(safe-area-inset-bottom) + 96px)" }}>
      <Header
        onSettingsClick={() => setSettingsOpen(true)}
        onMoodClick={() => setMoodOpen(true)}
        onStatsClick={() => handleTabChange("stats")}
        statsActive={activeTab === "stats"}
        onWriteClick={() => setWriteOpen(true)}
        ideaCount={total}
      />

      <main className="px-4 pt-2 max-w-lg md:max-w-2xl mx-auto">
        {capsules && capsules.opened.length > 0 && !rewindOpen && (
          <button onClick={() => setRewindOpen(true)}
            className="w-full mb-3 rounded-xl px-4 py-3 text-left flex items-center gap-3 active:scale-[0.99] transition-transform"
            style={{ background: "linear-gradient(135deg, color-mix(in oklab, var(--primary) 25%, var(--card)), var(--card))", border: "1px solid var(--border)" }}>
            <IconBadge icon={Mail} tone="gold" size={38} />
            <span className="min-w-0">
              <span className="block text-sm font-semibold" style={{ color: "var(--foreground)" }}>
                {capsules.opened.length === 1 ? "A time capsule just opened" : `${capsules.opened.length} time capsules just opened`}
              </span>
              <span className="block text-xs" style={{ color: "var(--muted-foreground)" }}>
                You sealed it on {prettyDay(capsules.opened[0].created_at)}. Tap to read it.
              </span>
            </span>
          </button>
        )}
        {activeTab === "ideas" && (
          <IdeaFeed
            ideas={feedIdeas}
            isLoading={feedLoading}
            onRefresh={() => feedRefresh()}
            onStar={feedStar}
            onLoadMore={feedLoadMore}
            hasMore={feedHasMore}
            range={range}
            onRangePickerOpen={() => setRangeSheetOpen(true)}
            onRangeClear={() => setRange(null)}
            starredIdeas={starredIdeas}
            onStarredStar={handleStarFromStarredTab}
            onViewModeChange={setFeedMode}
            starredExtras={starredExtras}
          />
        )}

        {activeTab === "search" && (
          <>
            <SearchBar
              query={search.query}
              onQueryChange={search.setQuery}
              onClear={search.clear}
            />
            <TagChips
              mode="filter"
              value={search.tagId}
              onChange={search.setTagId}
              leading={<LinksChip active={search.linksOnly} onChange={search.setLinksOnly} />}
              onManage={() => setSettingsOpen(true)}
              className="mb-4"
            />
            <SearchResults
              query={search.query}
              tagId={search.tagId}
              linksOnly={search.linksOnly}
              matches={search.matches}
              isSearching={search.isSearching}
              hasMore={search.hasMore}
              loadingMore={search.loadingMore}
              onLoadMore={search.loadMore}
            />
          </>
        )}

        {activeTab === "feed" && <FeedView />}

        {activeTab === "library" && <LibraryView stamp={ideas.slice(0, 20).map((i) => `${i.id}:${i.media.length}`).join()} />}

        {activeTab === "stats" && <StatsView ideas={ideas} />}

      </main>

      <BottomNav activeTab={activeTab} onTabChange={handleTabChange} onAdd={() => setCaptureOpen(true)} />

      <MoodSheet open={moodOpen} onOpenChange={setMoodOpen} />

      <DateRangeSheet
        open={rangeSheetOpen}
        onOpenChange={setRangeSheetOpen}
        range={range}
        onApply={setRange}
        onClear={() => setRange(null)}
      />

      <CaptureSheet
        open={captureOpen}
        onOpenChange={(v) => {
          setCaptureOpen(v);
          if (!v) setAutoRecord(false);
        }}
        onAdd={handleAdd}
        onSketchOpen={() => {
          setCaptureOpen(false);
          setSketchOpen(true);
        }}
        sketchBlob={sketchBlob}
        clearSketch={() => setSketchBlob(null)}
        autoRecord={autoRecord}
        onAutoRecordConsumed={() => setAutoRecord(false)}
        initialPrompt={capturePrompt}
        onInitialPromptConsumed={() => setCapturePrompt(null)}
        acceptDrops={!sketchOpen && !writeOpen}
      />

      {writeOpen && (
        <WriteRoom
          onClose={() => setWriteOpen(false)}
          onSave={(content, location) => {
            handleAdd(content, undefined, location, []);
            toast.success("Idea saved");
          }}
        />
      )}

      <SketchPad
        open={sketchOpen}
        onClose={() => {
          setSketchOpen(false);
          setCaptureOpen(true);
        }}
        onSave={(blob) => {
          setSketchBlob(blob);
          setSketchOpen(false);
          setCaptureOpen(true);
        }}
      />

      <Rewind
        open={rewindOpen}
        onClose={() => {
          setRewindOpen(false);
          setRewindStart(null);
          clearPendingReply();
        }}
        startId={rewindStart}
        onReply={(content, parentId) => handleAdd(content, undefined, null, [], { parentId })}
      />

      {wrapped.open && (
        <Wrapped
          open
          month={wrapped.month}
          onClose={() => setWrapped({ open: false })}
        />
      )}

      <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
        <DialogContent style={{ backgroundColor: "var(--background)", borderColor: "var(--border)" }}>
          <DialogHeader>
            <DialogTitle style={{ color: "var(--foreground)" }}>Settings</DialogTitle>
          </DialogHeader>
          <div className="space-y-6 pt-1">
            {/* Profile */}
            <div className="flex flex-col items-center gap-2">
              <button
                onClick={() => avatarInputRef.current?.click()}
                className="relative active:opacity-70 transition-opacity"
              >
                <AvatarCircle username={profile?.display_name || username} avatarUrl={avatarUrl} size={72} />
                <div
                  className="absolute inset-0 rounded-full flex items-center justify-center opacity-0 hover:opacity-100 transition-opacity"
                  style={{ backgroundColor: "rgba(0,0,0,0.4)" }}
                >
                  <span className="text-white text-xs font-medium">Edit</span>
                </div>
              </button>
              <p className="text-[11px]" style={{ color: "var(--muted-foreground)" }}>Tap to change photo</p>
              <DisplayName
                username={username}
                profile={profile}
                onSaved={(p) => setProfile((cur) => (cur ? { ...cur, ...p } : cur))}
              />
              <input
                ref={avatarInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handleAvatarChange}
              />
            </div>

            <GoogleLink />

            <Link href="/install" className="block py-2.5 -my-1 text-sm underline" style={{ color: "var(--foreground)" }}>
              How to install on your phone or computer
            </Link>
            <Link href="/about" className="block py-2.5 -my-1 text-sm underline" style={{ color: "var(--foreground)" }}>
              About Think Tank
            </Link>

            <LocationToggle />

            {/* Face ID */}
            <BiometricToggle />

            <NotifySettingsPanel />

            {/* Theme (ThemeSelector has its own heading) */}
            <ThemeSelector />

            {/* Tags */}
            <TagManager />
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
