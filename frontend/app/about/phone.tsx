"use client";

import { useTheme } from "@/components/theme/theme-provider";
import styles from "./about.module.css";

// A phone-shaped frame around screenshots taken from a demo account (made-up
// notes). Several frames animate: "swipe" (three) slides like Rewind, "story"
// (three) cuts between slides like Wrapped, "flip" alternates two.
export type Motion = "swipe" | "story" | "flip";

// Every theme has its own set in public/shots/t/. Wrapped keeps its own colours.
const src = (theme: string, name: string) =>
  theme === "minimal-dark" || name.startsWith("wrap") ? `/shots/${name}.webp` : `/shots/t/${theme}/${name}.webp`;

export function Phone({ shots, alt, motion }: { shots: string[]; alt: string; motion?: Motion }) {
  const { theme } = useTheme();
  return (
    <div className={styles.phone}>
      <div className={motion ? styles[motion] : undefined}>
        {shots.map((name, i) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={name} src={src(theme, name)} alt={i === 0 ? alt : ""} width={585} height={1200}
            loading="lazy" decoding="async" className={styles.shot}
            // A theme without its own picture shows the default one.
            onError={(e) => { if (!e.currentTarget.src.endsWith(`/shots/${name}.webp`)) e.currentTarget.src = `/shots/${name}.webp`; }} />
        ))}
      </div>
    </div>
  );
}
