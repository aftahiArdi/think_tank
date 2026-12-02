"use client";

interface GlowCardProps {
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  onClick?: () => void;
}

/**
 * Card surface with a press-scale on touch and a hover lift + cursor-following
 * glow on desktop. All of it is CSS (`.tt-card` in globals.css): the pointer
 * position is written straight to CSS variables, so hovering never re-renders
 * the card, and there is no per-card media-query listener or mount-time swap
 * between a touch and a desktop variant.
 */
export function GlowCard({ children, className = "", style, onClick }: GlowCardProps) {
  return (
    <div
      className={`tt-card ${className}`}
      onClick={onClick}
      onPointerMove={(e) => {
        if (e.pointerType !== "mouse") return;
        const el = e.currentTarget;
        const r = el.getBoundingClientRect();
        el.style.setProperty("--gx", `${e.clientX - r.left}px`);
        el.style.setProperty("--gy", `${e.clientY - r.top}px`);
      }}
      style={onClick ? { ...style, cursor: "pointer" } : style}
    >
      {children}
    </div>
  );
}
