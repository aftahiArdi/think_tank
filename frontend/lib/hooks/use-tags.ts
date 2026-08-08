import { useCallback } from "react";
import useSWR from "swr";
import {
  listTags,
  createTag as apiCreateTag,
  updateTag as apiUpdateTag,
  deleteTag as apiDeleteTag,
} from "@/lib/api";
import type { Tag } from "@/lib/types";

// Referentially stable so consumers don't re-render on every SWR tick while the
// first fetch is in flight.
const EMPTY: Tag[] = [];

export function useTags() {
  const { data, isLoading, mutate } = useSWR<{ tags: Tag[] }>("tags", listTags);
  const tags = data?.tags ?? EMPTY;

  // Create and update revalidate rather than patching the cache by hand: the
  // server owns sort_order and idea_count, and a tag list is a handful of rows,
  // so a refetch is cheaper than keeping two copies of that logic in sync.
  const addTag = useCallback(
    async (name: string, color?: string) => {
      const created = await apiCreateTag(name, color);
      await mutate();
      return created;
    },
    [mutate],
  );

  const renameTag = useCallback(
    async (id: number, data: { name?: string; color?: string; sort_order?: number }) => {
      await apiUpdateTag(id, data);
      await mutate();
    },
    [mutate],
  );

  const removeTag = useCallback(
    async (id: number) => {
      // Optimistic: the row vanishes on tap. A failure rolls back to the
      // pre-delete list.
      await mutate(
        async () => {
          await apiDeleteTag(id);
          return listTags();
        },
        {
          optimisticData: { tags: tags.filter((t) => t.id !== id) },
          rollbackOnError: true,
          revalidate: false,
        },
      );
    },
    [mutate, tags],
  );

  return { tags, isLoading, addTag, renameTag, removeTag, mutate };
}
