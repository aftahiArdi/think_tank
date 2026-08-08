"use client";

import { useTags } from "@/lib/hooks/use-tags";
import { haptics } from "@/lib/haptics";
import type { Tag } from "@/lib/types";

type SelectProps = {
  mode: "select";
  value: number[];
  onChange: (ids: number[]) => void;
};

type FilterProps = {
  mode: "filter";
  value: number | null;
  onChange: (id: number | null) => void;
};

type TagChipsProps = (SelectProps | FilterProps) & {
  /** When supplied, an empty tag list renders a chip linking here. Callers that
   *  omit it render nothing at all — see the note in the empty branch below. */
  onManage?: () => void;
  className?: string;
};

function Chip({
  tag,
  active,
  onClick,
}: {
  tag: Tag;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className="px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap flex-shrink-0 active:opacity-70 transition-opacity"
      style={{
        backgroundColor: active ? tag.color : "var(--card)",
        // Selected chips carry an arbitrary user-chosen hue, so white is the
        // only foreground guaranteed to stay legible across the swatch set.
        color: active ? "#ffffff" : "var(--muted-foreground)",
        border: active ? `1px solid ${tag.color}` : "1px solid var(--border)",
      }}
    >
      {tag.name}
    </button>
  );
}

export function TagChips(props: TagChipsProps) {
  const { tags, isLoading } = useTags();
  const { onManage, className } = props;

  // Nothing to show and nothing to say while the first fetch is in flight —
  // rendering a spinner here would shift the capture sheet on every open.
  if (isLoading) return null;

  if (tags.length === 0) {
    // The capture sheet passes no onManage: a dead-end chip that closes the
    // sheet mid-thought is exactly the friction this feature avoids.
    if (!onManage) return null;
    return (
      <div className={className}>
        <button
          type="button"
          onClick={onManage}
          className="px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap"
          style={{
            backgroundColor: "var(--card)",
            color: "var(--muted-foreground)",
            border: "1px dashed var(--border)",
          }}
        >
          ＋ Add tags
        </button>
      </div>
    );
  }

  // Narrowing reads props.mode rather than a destructured copy — TypeScript
  // cannot discriminate a union through a destructured variable.
  const isActive = (id: number) =>
    props.mode === "select" ? props.value.includes(id) : props.value === id;

  const toggle = (id: number) => {
    haptics.tap();
    if (props.mode === "select") {
      const next = props.value.includes(id)
        ? props.value.filter((v) => v !== id)
        : [...props.value, id];
      props.onChange(next);
    } else {
      // Tapping the active chip clears the filter — the row doubles as its own
      // "All" affordance, so no extra chip is needed.
      props.onChange(props.value === id ? null : id);
    }
  };

  return (
    <div className={`flex gap-1.5 overflow-x-auto scrollbar-hide ${className ?? ""}`}>
      {tags.map((tag) => (
        <Chip
          key={tag.id}
          tag={tag}
          active={isActive(tag.id)}
          onClick={() => toggle(tag.id)}
        />
      ))}
    </div>
  );
}
