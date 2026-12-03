"use client";

import { useState } from "react";
import { Trash2, Plus } from "lucide-react";
import { useTags } from "@/lib/hooks/use-tags";
import { toast } from "sonner";

// Fixed swatch set rather than a colour picker: six distinguishable hues is
// enough for a chip row, and it keeps every tag legible against the white
// foreground TagChips uses on a selected chip.
const SWATCHES = [
  "#f472b6",
  "#60a5fa",
  "#34d399",
  "#facc15",
  "#fb923c",
  "#a78bfa",
];

function nextSwatch(current: string) {
  // indexOf returns -1 for a colour not in the set (e.g. the server default),
  // which lands on SWATCHES[0] — the desired "start from the beginning".
  return SWATCHES[(SWATCHES.indexOf(current) + 1) % SWATCHES.length];
}

export function TagManager() {
  const { tags, addTag, renameTag, removeTag } = useTags();
  const [name, setName] = useState("");
  const [color, setColor] = useState(SWATCHES[0]);
  const [saving, setSaving] = useState(false);
  const [confirmId, setConfirmId] = useState<number | null>(null);

  const submit = async () => {
    const trimmed = name.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    try {
      await addTag(trimmed, color);
      setName("");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not create tag.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <p
        className="text-[11px] uppercase tracking-wider mb-2"
        style={{ color: "var(--muted-foreground)" }}
      >
        Tags
      </p>

      <div className="space-y-1.5 mb-3">
        {tags.map((tag) => (
          <div key={tag.id} className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                renameTag(tag.id, { color: nextSwatch(tag.color) }).catch(() =>
                  toast.error("Could not update tag."),
                )
              }
              aria-label={`Change colour of ${tag.name}`}
              className="tap w-4 h-4 mx-1.5 rounded-full flex-shrink-0"
              style={{ backgroundColor: tag.color }}
            />
            <input
              defaultValue={tag.name}
              aria-label={`Rename ${tag.name}`}
              autoCapitalize="none"
              enterKeyHint="done"
              maxLength={30}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur();
              }}
              onBlur={(e) => {
                const next = e.target.value.trim();
                if (!next || next === tag.name) {
                  e.target.value = tag.name;
                  return;
                }
                const input = e.target;
                renameTag(tag.id, { name: next }).catch((err) => {
                  input.value = tag.name;
                  toast.error(err instanceof Error ? err.message : "Rename failed.");
                });
              }}
              className="flex-1 h-11 bg-transparent outline-none text-sm min-w-0"
              style={{ color: "var(--foreground)" }}
            />
            <span
              className="text-[11px] tabular-nums"
              style={{ color: "var(--muted-foreground)" }}
            >
              {tag.idea_count ?? 0}
            </span>
            {confirmId === tag.id ? (
              <button
                type="button"
                onClick={() => {
                  setConfirmId(null);
                  removeTag(tag.id).catch(() => toast.error("Could not delete tag."));
                }}
                className="tap text-[11px] px-2 py-1 rounded-md"
                style={{ backgroundColor: "var(--card)", color: "#ef4444" }}
              >
                Delete?
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmId(tag.id)}
                aria-label={`Delete ${tag.name}`}
                className="tap p-1"
                style={{ color: "var(--muted-foreground)" }}
              >
                <Trash2 size={14} />
              </button>
            )}
          </div>
        ))}
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setColor(nextSwatch(color))}
          aria-label="Change new tag colour"
          className="tap w-4 h-4 mx-1.5 rounded-full flex-shrink-0"
          style={{ backgroundColor: color }}
        />
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) submit();
          }}
          placeholder="New tag"
          autoCapitalize="none"
          enterKeyHint="done"
          maxLength={30}
          className="flex-1 h-11 bg-transparent outline-none text-sm min-w-0"
          style={{ color: "var(--foreground)" }}
        />
        <button
          type="button"
          onClick={submit}
          disabled={!name.trim() || saving}
          aria-label="Create tag"
          className="tap p-1 disabled:opacity-40"
          style={{ color: "var(--muted-foreground)" }}
        >
          <Plus size={16} />
        </button>
      </div>

      <p className="text-[11px] mt-2" style={{ color: "var(--muted-foreground)" }}>
        Deleting a tag keeps every idea — it only removes the label.
      </p>
    </div>
  );
}
