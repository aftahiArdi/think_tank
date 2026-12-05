"use client";

import { Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { listTags } from "@/lib/api";
import { useTags } from "@/lib/hooks/use-tags";
import { haptics } from "@/lib/haptics";
import type { Tag } from "@/lib/types";

type SelectProps = {
  mode: "select";
  value: number[];
  onChange: (ids: number[]) => void;
  /** True while a typed tag hasn't been added yet, so a caller can hold Save. */
  onPendingChange?: (pending: boolean) => void;
};

type FilterProps = {
  mode: "filter";
  value: number | null;
  onChange: (id: number | null) => void;
  /** Chips shown before the tags in the same row (Search's Links filter). */
  leading?: React.ReactNode;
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
      className="tt-chip min-h-10 px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap flex-shrink-0 active:opacity-70 transition-opacity"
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

const NEW_TAG_COLORS = ["#f472b6", "#60a5fa", "#34d399", "#facc15", "#fb923c", "#a78bfa"];

/** "+ Tag": type a name, press return, and it is created and picked in one go,
 *  without leaving the note. Typing an existing name just picks that tag. */
function AddTag({ value, onChange, onPendingChange }: Omit<SelectProps, "mode">) {
  const { tags, addTag, mutate } = useTags();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const latest = useRef(value);
  useEffect(() => {
    latest.current = value;
  }, [value]);

  const pending = busy || name.trim() !== "";
  const report = useRef(onPendingChange);
  useEffect(() => {
    report.current = onPendingChange;
    onPendingChange?.(pending);
  }, [pending, onPendingChange]);
  useEffect(() => () => report.current?.(false), []);

  const close = () => {
    setName("");
    setOpen(false);
  };

  const pick = (id: number) => {
    if (!latest.current.includes(id)) onChange([...latest.current, id]);
  };

  const commit = async () => {
    const wanted = name.trim();
    if (!wanted) return close();
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const named = (list: Tag[]) => list.find((t) => t.name.toLowerCase() === wanted.toLowerCase());
    try {
      let tag = named(tags);
      if (!tag) {
        try {
          tag = await addTag(wanted, NEW_TAG_COLORS[tags.length % NEW_TAG_COLORS.length]);
        } catch (e) {
          // Made on another device since this list was loaded.
          tag = named((await listTags()).tags);
          if (!tag) throw e;
          await mutate();
        }
      }
      haptics.tap();
      pick(tag.id);
      close();
    } catch (e) {
      toast.error(`Couldn't add that tag: ${e instanceof Error ? e.message : "unknown error"}`);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="tt-chip min-h-10 px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap active:opacity-70"
        style={{ color: "var(--foreground)", border: "1px dashed var(--muted-foreground)" }}
      >
        <Plus size={12} strokeWidth={2.5} className="inline-block align-[-2px] mr-1" aria-hidden />
        {tags.length === 0 ? "Add a tag" : "New tag"}
      </button>
    );
  }

  return (
    <div className="flex items-center gap-1.5">
      <input
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter" || e.key === "Escape") {
            // Keep these from also saving or closing the whole note.
            e.preventDefault();
            e.stopPropagation();
            if (e.key === "Enter") void commit();
            else close();
          }
        }}
        placeholder="Tag name"
        aria-label="New tag name"
        maxLength={30}
        enterKeyHint="done"
        autoCapitalize="none"
        className="w-36 rounded-full px-3 py-1 text-base outline-none"
        style={{ backgroundColor: "var(--card)", color: "var(--foreground)", border: "1px solid var(--primary)" }}
      />
      <button
        type="button"
        // Keeps focus in the box, so the keyboard doesn't drop before the tap lands.
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => void commit()}
        disabled={busy || !name.trim()}
        className="min-h-10 px-3 py-1.5 rounded-full text-xs font-semibold disabled:opacity-40"
        style={{ backgroundColor: "var(--foreground)", color: "var(--background)" }}
      >
        {busy ? "Adding…" : "Add"}
      </button>
    </div>
  );
}

export function TagChips(props: TagChipsProps) {
  const { tags, isLoading } = useTags();
  const { onManage, className } = props;

  // Nothing to show and nothing to say while the first fetch is in flight —
  // rendering a spinner here would shift the capture sheet on every open.
  if (isLoading) return null;

  if (tags.length === 0 && props.mode === "filter") {
    // Callers without somewhere to manage tags show nothing.
    if (!onManage) return props.leading ? <div className={`flex gap-1.5 ${className ?? ""}`}>{props.leading}</div> : null;
    return (
      <div className={`flex gap-1.5 ${className ?? ""}`}>
        {props.leading}
        <button
          type="button"
          onClick={onManage}
          className="min-h-10 px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap"
          style={{
            backgroundColor: "var(--card)",
            color: "var(--muted-foreground)",
            border: "1px dashed var(--border)",
          }}
        >
          <Plus size={12} strokeWidth={2.5} className="inline-block align-[-2px] mr-1" aria-hidden />
          Add tags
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
    <div
      className={`flex gap-1.5 ${props.mode === "select" ? "flex-wrap items-center" : "overflow-x-auto scrollbar-hide"} ${className ?? ""}`}
    >
      {props.mode === "select" && (
        <AddTag value={props.value} onChange={props.onChange} onPendingChange={props.onPendingChange} />
      )}
      {props.mode === "filter" && props.leading}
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
