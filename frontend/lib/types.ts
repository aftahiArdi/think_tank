export interface IdeaMedia {
  id: number;
  filename: string;
  /** "file": a document (PDF, Markdown, …). Only ever downloaded, never shown. */
  media_type: "image" | "sketch" | "video" | "audio" | "file";
  file_size: number;
  url: string;
  /** Audio only: its album cover (changes address when the cover changes). */
  cover?: string | null;
  /** Colours of a cover the owner picked. */
  cover_palette?: string[] | null;
}

export interface Category {
  id: number;
  name: string;
  color: string;
  sort_order: number;
}

export interface Tag {
  id: number;
  name: string;
  color: string;
  sort_order: number;
  /** Present on GET /tags; not included on tags nested inside an Idea. */
  idea_count?: number;
}

export interface Idea {
  id: number;
  content: string;
  /** Set when this note was written as a reply to an older note (Rewind). */
  parent_id?: number | null;
  /** Replies in this idea's thread, at any depth. Only the feed list sends it. */
  reply_count?: number;
  /** The reflection prompt this note answers, if it was written to one. */
  prompt?: string | null;
  timestamp: string;
  media_type: "text" | "image" | "sketch" | "video" | "audio" | "file" | "mixed";
  has_media: boolean;
  starred: boolean;
  /** When it was starred ("YYYY-MM-DD HH:MM:SS", Vancouver); null for older stars. */
  starred_at?: string | null;
  owner_username: string;
  is_shared: boolean;
  category: Category | null;
  tags: Tag[];
  media: IdeaMedia[];
  latitude: number | null;
  longitude: number | null;
  location_name: string | null;
  /** Set only on rows that live in the offline outbox, not yet on the server.
   *  "pending" = will be sent automatically; "rejected" = the server refused it. */
  sync?: "pending" | "rejected";
  sync_error?: string;
  client_id?: string;
}

/** A file on a shared post. The feed API has not always sent `filename` (only
 *  `url`), so it is optional here: code must use `mediaName()` and cope with
 *  either. Typing it as IdeaMedia once let a missing filename crash the feed. */
export type FeedMedia = Omit<IdeaMedia, "filename"> & { filename?: string };

export interface FeedPost {
  id: number;
  idea_id: number;
  shared_at: string;
  author: {
    username: string;
    /** Name shown on the feed (the username when none is set). */
    display_name: string;
    avatar_url: string | null;
  };
  content: string;
  media: FeedMedia[];
  is_mine: boolean;
  viewer_starred: boolean;
  /** When the viewer starred it; only sent by GET /feed/starred. */
  starred_at?: string;
}

export interface FeedIdeaDetail {
  id: number;
  content: string;
  timestamp: string;
  media_type: string;
  has_media: boolean;
  shared_at: string;
  author: { username: string; display_name: string; avatar_url: string | null };
  is_mine: boolean;
  viewer_starred: boolean;
  category: { id: number; name: string; color: string } | null;
  media: IdeaMedia[];
}

// Semantic results carry the full idea shape so IdeaCard renders them
// identically to feed and text-search results.
export interface SearchResult extends Idea {
  similarity: number;
}

export type ThemeName =
  | "aivazovsky"
  | "retrofuture"
  | "lilies"
  | "blackboard"
  | "marigold"
  | "willow"
  | "durer"
  | "haeckel"
  | "minimal-dark"
  | "soft-neutral"
  | "glass-modern"
  | "midnight"
  | "moonlight"
  | "warm-charcoal"
  | "nord"
  | "forest"
  | "retro"
  | "snow-leopard"
  | "ios-6"
  | "catppuccin"
  | "gruvbox"
  | "dracula"
  | "tactical"
  | "braun"
  | "runner"
  | "phantom"
  | "void"
  | "nier-beige"
  | "lookout"
  | "antiquity"
  | "retroism"
  | "retroism-dark"
  | "aero"
  | "aero-pool"
  | "balatro"
  | "brutalist"
  | "neumorphic"
  | "neumorphic-dark"
  | "eva"
  | "psychedelia"
  | "cassette"
  | "industrial"
  | "odyssey"
  | "te";

export interface Mood {
  id: number;
  mood_value: number;
  timestamp: string;
  label: string | null;
  cause: string | null;
  idea_id: number | null;
}

export interface MoodHistory {
  moods: Mood[];
  average: number | null;
  average_label: string | null;
}
