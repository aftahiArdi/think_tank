import styles from "./about.module.css";

// A phone-shaped frame around screenshots taken from a demo account (made-up
// notes). Several frames animate: "swipe" (three) slides like Rewind, "story"
// (three) cuts between slides like Wrapped, "flip" alternates two.
export type Motion = "swipe" | "story" | "flip";

export function Phone({ shots, alt, motion }: { shots: string[]; alt: string; motion?: Motion }) {
  return (
    <div className={styles.phone}>
      <div className={motion ? styles[motion] : undefined}>
        {shots.map((name, i) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={name} src={`/shots/${name}.webp`} alt={i === 0 ? alt : ""} width={585} height={1200}
            loading="lazy" className={styles.shot} />
        ))}
      </div>
    </div>
  );
}
