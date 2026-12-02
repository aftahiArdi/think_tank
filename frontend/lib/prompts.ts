// Reflection prompts: therapy and psychology methods (CBT, ACT, DBT, expressive
// writing…), philosophy, fiction, and books from Ardi's shelf. Some are
// questions, some are ideas to sit with.
// The list is bundled so prompts work offline and cost no request.
// test_reflection.py checks every entry has text, a method and a source.
import PROMPTS from "./reflection-prompts.json";

export interface ReflectionPrompt {
  id: string;
  text: string;
  method: string;
  source: string;
  /** question (default): something to answer. thought: an idea to sit with. */
  kind?: "question" | "thought";
}

export const REFLECTION_PROMPTS = PROMPTS as ReflectionPrompt[];

/** Stable per calendar day, so the app (and anything else) agrees on "today's prompt". */
export function promptOfTheDay(day: string = new Date().toLocaleDateString("en-CA")): ReflectionPrompt {
  let h = 0;
  for (const ch of day) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return REFLECTION_PROMPTS[h % REFLECTION_PROMPTS.length];
}

const SHOWN_KEY = "tt-prompts-shown";

/** Random prompt you haven't been shown yet (a shuffle bag kept in
 *  localStorage): every prompt comes up once before any repeats. */
export function randomPrompt(excludeId?: string): ReflectionPrompt {
  let shown: string[] = [];
  try {
    shown = JSON.parse(localStorage.getItem(SHOWN_KEY) || "[]");
    if (!Array.isArray(shown)) shown = [];
  } catch {
    /* storage unavailable: plain random */
  }
  const skip = new Set(shown);
  if (excludeId) skip.add(excludeId);
  let pool = REFLECTION_PROMPTS.filter((p) => !skip.has(p.id));
  if (pool.length === 0) {
    shown = [];
    pool = REFLECTION_PROMPTS.filter((p) => p.id !== excludeId);
  }
  const pick = pool[Math.floor(Math.random() * pool.length)];
  try {
    localStorage.setItem(SHOWN_KEY, JSON.stringify([...shown, pick.id]));
  } catch {
    /* storage unavailable */
  }
  return pick;
}

export function findPrompt(text: string | null | undefined): ReflectionPrompt | undefined {
  return text ? REFLECTION_PROMPTS.find((p) => p.text === text) : undefined;
}
