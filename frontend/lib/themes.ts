// Every theme, once: Settings, the About page, the cursor, pointers and intro all
// read this list. Adding a theme? Follow docs/adding-a-theme.md.
import type { ThemeName } from "./types";
import type { CaretStyleId } from "./caret-styles";
import type { PointerLook } from "./pointer-images";

export type ThemeGroup = "Minimal" | "Code" | "Retro" | "Games" | "Art";
export interface ThemeInfo {
  name: ThemeName;
  label: string;
  bg: string;
  card: string;
  accent: string;
  group: ThemeGroup;
  light?: boolean;
  art?: string;
  /** The artist whose work the theme uses, shown wherever it is chosen. */
  by?: { name: string; url: string };
  /** Text cursor, smear and opening intro family (lib/caret-styles.ts). */
  style: CaretStyleId;
  /** Mouse pointer look (lib/pointer-images.ts). */
  pointer: PointerLook;
}

export const THEMES: ThemeInfo[] = [
  { name: "minimal-dark",  label: "Minimal Dark",  bg: "#0a0a0a", card: "#141414",              accent: "#fafafa", group: "Minimal", style: "soft", pointer: "standard" },
  { name: "soft-neutral",  label: "Soft Neutral",  bg: "#f8f7f4", card: "#ffffff",              accent: "#1a1a1a", group: "Minimal", light: true, style: "soft", pointer: "standard" },
  { name: "glass-modern",  label: "Glass Modern",  bg: "#0f0f1a", card: "rgba(255,255,255,.06)", accent: "#a78bfa", group: "Minimal", style: "glow", pointer: "glass" },
  { name: "midnight",      label: "Midnight",      bg: "#0d1117", card: "#161b22",              accent: "#e6edf3", group: "Minimal", style: "soft", pointer: "standard" },
  { name: "moonlight",     label: "Moonlight",     bg: "#1e1e2e", card: "#27273a",              accent: "#cba6f7", group: "Code", style: "soft", pointer: "standard" },
  { name: "warm-charcoal", label: "Warm",          bg: "#111110", card: "#1c1b1a",              accent: "#eeede9", group: "Minimal", style: "soft", pointer: "standard" },
  { name: "nord",          label: "Nord",          bg: "#1a1e2e", card: "#242938",              accent: "#89b4fa", group: "Code", style: "soft", pointer: "standard" },
  { name: "forest",        label: "Forest",        bg: "#0d1210", card: "#141d19",              accent: "#4ade80", group: "Minimal", style: "soft", pointer: "standard" },
  { name: "retro", label: "Retro", bg: "#020a04", card: "#05140a", accent: "#6dff8e", group: "Retro", style: "terminal", pointer: "pixel" },
  { name: "snow-leopard", label: "Snow Leopard", bg: "#222427", card: "#2f3235", accent: "#f0f1f2", group: "Retro", style: "soft", pointer: "standard" },
  { name: "ios-6", label: "iOS 6", bg: "#17191c", card: "#26292e", accent: "#f2f3f5", group: "Retro", style: "soft", pointer: "standard" },
  { name: "catppuccin", label: "Catppuccin", bg: "#1e1e2e", card: "#2a2b3c", accent: "#cba6f7", group: "Code", style: "soft", pointer: "standard" },
  { name: "gruvbox", label: "Gruvbox", bg: "#282828", card: "#32302f", accent: "#fabd2f", group: "Code", style: "soft", pointer: "standard" },
  { name: "dracula", label: "Dracula", bg: "#282a36", card: "#343746", accent: "#bd93f9", group: "Code", style: "soft", pointer: "standard" },
  { name: "tactical", label: "Tactical", bg: "#0b1016", card: "#131b24", accent: "#e8c36a", group: "Games", style: "terminal", pointer: "analog" },
  { name: "braun", label: "Braun", bg: "#161614", card: "#1f1f1c", accent: "#ff6a2b", group: "Minimal", style: "hard", pointer: "standard" },
  { name: "runner", label: "Runner", bg: "#0b0d0e", card: "#14171a", accent: "#ff4d00", group: "Games", style: "hard", pointer: "angular" },
  { name: "phantom", label: "Phantom", bg: "#0b0b0b", card: "#161616", accent: "#d91e2a", group: "Games", style: "hard", pointer: "angular" },
  { name: "void", label: "Void", bg: "#090a0d", card: "#101217", accent: "#cfe6ff", group: "Games", style: "glow", pointer: "halo" },
  { name: "nier-beige", label: "NieR Beige", bg: "#d8cebe", card: "#e4dccd", accent: "#2e2a26", group: "Games", light: true, style: "ink", pointer: "slim" },
  { name: "lookout", label: "Lookout", bg: "#23191e", card: "#30222a", accent: "#f97316", group: "Games", style: "hard", pointer: "standard" },
  { name: "antiquity", label: "Antiquity", bg: "#181818", card: "#222120", accent: "#fccf8a", group: "Art", art: "/themes/antiquity-sky.webp", by: { name: "diinki", url: "https://github.com/diinki/linux-antiquity" }, style: "ink", pointer: "gilded" },
  { name: "retrofuture", label: "Retrofuture", bg: "#171615", card: "#1f1b1d", accent: "#e2b3ce", group: "Art", art: "/themes/orn/retro-bigcat.webp", by: { name: "diinki", url: "https://github.com/diinki/diinki-retrofuture" }, style: "ink", pointer: "stripes" },
  { name: "lilies", label: "Lilies", bg: "#c3c9a8", card: "#ececd6", accent: "#44603c", group: "Art", light: true, art: "/themes/orn/lily-bloom.webp", by: { name: "diinki, after Georges Riom", url: "https://github.com/diinki/wallpapers" }, style: "ink", pointer: "slim" },
  { name: "blackboard", label: "Blackboard", bg: "#1c1c1d", card: "#282829", accent: "#e6e2d8", group: "Art", by: { name: "diinki", url: "https://github.com/diinki/wallpapers" }, style: "chalk", pointer: "chalk" },
  { name: "marigold", label: "Marigold", bg: "#0b1c33", card: "#091c34", accent: "#ffb9a8", group: "Art", art: "/themes/orn/mari-flower.webp", by: { name: "William Morris, 1875", url: "https://commons.wikimedia.org/wiki/File:Sidewall,_Marigold,_1875_(CH_18340089).jpg" }, style: "ink", pointer: "slim" },
  { name: "willow", label: "Willow", bg: "#122726", card: "#122423", accent: "#f5b84a", group: "Art", art: "/themes/orn/willow-disc.webp", by: { name: "William Morris", url: "https://commons.wikimedia.org/wiki/File:Willow_Bough_MET_DP306734.jpg" }, style: "ink", pointer: "slim" },
  { name: "durer", label: "Dürer’s Sky", bg: "#1d1710", card: "#1e1810", accent: "#d9b36c", group: "Art", art: "/themes/orn/durer-medal.webp", by: { name: "Albrecht Dürer, 1515", url: "https://commons.wikimedia.org/wiki/File:The_Celestial_Map-_Northern_Hemisphere_MET_DP102235.jpg" }, style: "ink", pointer: "gilded" },
  { name: "haeckel", label: "Haeckel", bg: "#efe9db", card: "#fdfaf2", accent: "#9c3d2c", group: "Art", light: true, art: "/themes/orn/haeckel-medal.webp", by: { name: "Ernst Haeckel, 1904", url: "https://commons.wikimedia.org/wiki/File:Kunstformen_der_Natur_(Tafel_31)_BHL47388125.jpg" }, style: "ink", pointer: "slim" },
  { name: "aivazovsky", label: "Aivazovsky", bg: "#0e1a22", card: "#0f1d28", accent: "#d8a94e", group: "Art", art: "/themes/orn/rus-moon.webp", by: { name: "Ivan Aivazovsky", url: "https://commons.wikimedia.org/wiki/File:Ivan_Aivazovsky_Constantinople_in_moonlight.jpg" }, style: "ink", pointer: "slim" },
  { name: "retroism", label: "Retroism", bg: "#77baae", card: "#d8d8d8", accent: "#207874", group: "Retro", light: true, by: { name: "diinki", url: "https://github.com/diinki/linux-retroism" }, style: "pixel", pointer: "pixel" },
  { name: "retroism-dark", label: "Retro Dark", bg: "#14302c", card: "#2e2e31", accent: "#4cc4ba", group: "Retro", by: { name: "diinki", url: "https://github.com/diinki/linux-retroism" }, style: "terminal", pointer: "pixel" },
  { name: "aero", label: "Aero", bg: "#e9f6ff", card: "#fbfeff", accent: "#1478b6", group: "Retro", light: true, style: "glow", pointer: "glass" },
  { name: "aero-pool", label: "Aero Pool", bg: "#10382c", card: "#17463a", accent: "#6ff2c4", group: "Retro", art: "/themes/aero-pool.webp", by: { name: "diinki", url: "https://github.com/diinki/diinki-aero" }, style: "glow", pointer: "glass" },
  { name: "balatro", label: "Balatro", bg: "#1b3a31", card: "#2a3437", accent: "#fe5f55", group: "Games", style: "pixel", pointer: "pixel" },
  { name: "brutalist", label: "Brutalist", bg: "#f3eedd", card: "#ffffff", accent: "#00c2cb", group: "Minimal", light: true, style: "hard", pointer: "standard" },
  { name: "neumorphic", label: "Neumorphic", bg: "#e6e9ef", card: "#e6e9ef", accent: "#3b5bdb", group: "Minimal", light: true, style: "soft", pointer: "standard" },
  { name: "neumorphic-dark", label: "Neumorphic Dark", bg: "#1f2126", card: "#1f2126", accent: "#8fa8ff", group: "Minimal", style: "glow", pointer: "halo" },
  { name: "eva", label: "EVA", bg: "#07050c", card: "#120c1c", accent: "#9cff3c", group: "Art", by: { name: "nerv-ui by TheGreatGildo, after Neon Genesis Evangelion", url: "https://github.com/TheGreatGildo/nerv-ui" }, style: "terminal", pointer: "angular" },
  { name: "psychedelia", label: "Psychedelia", bg: "#07060d", card: "#100e1b", accent: "#c6ff00", group: "Art", style: "glow", pointer: "halo" },
  { name: "cassette", label: "Cassette Futurism", bg: "#1b1916", card: "#26231f", accent: "#f0a030", group: "Retro", style: "terminal", pointer: "analog" },
  { name: "industrial", label: "Industrial Gothic", bg: "#0b0c0d", card: "#15171a", accent: "#e0a046", group: "Art", style: "hard", pointer: "analog" },
  { name: "odyssey", label: "2001", bg: "#000000", card: "#0b0b0c", accent: "#ff2a1a", group: "Art", style: "hard", pointer: "angular" },
  { name: "te", label: "Field", bg: "#161719", card: "#1f2023", accent: "#ff5a1f", group: "Art", style: "hard", pointer: "standard" },
];
