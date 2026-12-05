import type { LucideIcon } from "lucide-react";

// The app's own set of "emoji": line icons on a lit gradient tile, used instead
// of the system emoji, which look different on every phone.

const TONES = {
  flame: ["#fdba74", "#ea580c"],
  violet: ["#c4b5fd", "#6d28d9"],
  sky: ["#93c5fd", "#2563eb"],
  rose: ["#f9a8d4", "#db2777"],
  gold: ["#fde68a", "#d97706"],
  silver: ["#e2e8f0", "#64748b"],
  bronze: ["#fdba74", "#9a3412"],
} as const;

export type Tone = keyof typeof TONES;

export function IconBadge({ icon: Icon, tone, size = 28, label }: {
  icon?: LucideIcon;
  tone: Tone;
  size?: number;
  /** Text shown instead of an icon, such as a rank number. */
  label?: string | number;
}) {
  const [light, deep] = TONES[tone];
  return (
    <span
      aria-hidden={label == null}
      className="inline-flex items-center justify-center flex-shrink-0 font-bold tabular-nums"
      style={{
        width: size,
        height: size,
        borderRadius: label == null ? "32%" : "50%",
        background: `linear-gradient(145deg, ${light}, ${deep})`,
        boxShadow: `inset 0 1px 0 rgba(255,255,255,0.45), 0 4px 12px -5px ${deep}`,
        color: "#fff",
        fontSize: size * 0.48,
        textShadow: "0 1px 1px rgba(0,0,0,0.3)",
      }}
    >
      {Icon ? <Icon size={Math.round(size * 0.55)} strokeWidth={2.2} /> : label}
    </span>
  );
}
