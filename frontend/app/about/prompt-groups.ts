import { REFLECTION_PROMPTS, type ReflectionPrompt } from "@/lib/prompts";

// Where the writing prompts come from, worked out from the bundled list so the
// counts and book titles on the About pages can't drift from the app.
const NAMED = ["From your shelf", "Philosophy", "Fiction & poetry", "Something to think about"];
const by = (method: string) => REFLECTION_PROMPTS.filter((p) => p.method === method);

const shelf = by("From your shelf");
// The same book is sometimes cited as "Camus, X" and "Albert Camus, X": count it
// once, keep the fuller name, and order by how many prompts it inspired.
const byTitle = new Map<string, { source: string; count: number }>();
for (const { source } of shelf) {
  const title = source.slice(source.indexOf(", ") + 2);
  const seen = byTitle.get(title);
  byTitle.set(title, {
    source: seen && seen.source.length > source.length ? seen.source : source,
    count: (seen?.count ?? 0) + 1,
  });
}
const books = [...byTitle.values()].sort((a, b) => b.count - a.count).map((b) => b.source);

export const PROMPT_COUNT = REFLECTION_PROMPTS.length;

export const PROMPT_GROUPS: { id: string; title: string; about: string; books?: string[]; prompts: ReflectionPrompt[] }[] = [
  {
    id: "books",
    title: "Books",
    about: `Written around ideas from ${books.length} books on the shelf of the person who built Think Tank (the app labels these "From your shelf"), such as ${books.slice(0, 5).join("; ")}.`,
    books,
    prompts: shelf,
  },
  {
    id: "psychology",
    title: "Psychology and therapy methods",
    about: "Based on methods such as CBT, ACT, DBT, expressive writing, self-compassion and positive psychology.",
    prompts: REFLECTION_PROMPTS.filter((p) => !NAMED.includes(p.method)),
  },
  {
    id: "philosophy",
    title: "Philosophy",
    about: "From thinkers such as Seneca, Aristotle, Epictetus, Marcus Aurelius and Thoreau.",
    prompts: by("Philosophy"),
  },
  {
    id: "fiction",
    title: "Fiction and poetry",
    about: "From writers such as Tolstoy, Rilke, Mary Oliver, Lewis Carroll and Tolkien.",
    prompts: by("Fiction & poetry"),
  },
  {
    id: "thoughts",
    title: "Something to think about",
    about: "Ideas and puzzles to sit with rather than answer.",
    prompts: by("Something to think about"),
  },
];
