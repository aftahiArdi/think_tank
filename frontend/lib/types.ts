export interface IdeaMedia {
  id: number;
  filename: string;
  media_type: "image" | "sketch" | "video" | "audio";
  file_size: number;
  url: string;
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
  /** The reflection prompt this note answers, if it was written to one. */
  prompt?: string | null;
  timestamp: string;
  media_type: "text" | "image" | "sketch" | "video" | "audio" | "mixed";
  has_media: boolean;
  starred: boolean;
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

export interface FeedPost {
  id: number;
  idea_id: number;
  shared_at: string;
  author: {
    username: string;
    avatar_url: string | null;
  };
  content: string;
  media: IdeaMedia[];
  is_mine: boolean;
  viewer_starred: boolean;
}

export interface FeedIdeaDetail {
  id: number;
  content: string;
  timestamp: string;
  media_type: string;
  has_media: boolean;
  shared_at: string;
  author: { username: string; avatar_url: string | null };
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
  | "minimal-dark"
  | "soft-neutral"
  | "glass-modern"
  | "midnight"
  | "moonlight"
  | "warm-charcoal"
  | "nord"
  | "forest";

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
