export function DownloadProgress({ value, label }: { value: number | null; label: string }) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value ?? undefined}
      className="h-1.5 w-full overflow-hidden rounded-full"
      style={{ backgroundColor: "color-mix(in srgb, var(--foreground) 16%, transparent)" }}
    >
      <div
        className={value === null
          ? "h-full w-1/3 rounded-full motion-safe:animate-[download-progress-sweep_1.4s_ease-in-out_infinite]"
          : "h-full rounded-full motion-safe:transition-[width] motion-safe:duration-300"}
        style={{ width: value === null ? undefined : `${value}%`, backgroundColor: "var(--foreground)" }}
      />
    </div>
  );
}
