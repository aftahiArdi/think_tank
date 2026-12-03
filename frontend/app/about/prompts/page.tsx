import { BackButton } from "@/components/layout/back-button";
import type { Metadata } from "next";
import { PROMPT_COUNT, PROMPT_GROUPS } from "../prompt-groups";

export const metadata: Metadata = {
  title: "Writing prompts · Think Tank",
  description: "Every writing prompt in Think Tank, and where it comes from.",
};

const card = { backgroundColor: "var(--card)", border: "1px solid var(--border)" };
const muted = { color: "var(--muted-foreground)" };

export default function PromptsPage() {
  return (
    <main className="min-h-screen px-5 py-12" style={{ backgroundColor: "var(--background)", color: "var(--foreground)" }}>
      <div className="mx-auto max-w-2xl space-y-5">
        <header className="space-y-2">
          <BackButton />
          <h1 className="text-2xl font-bold">All {PROMPT_COUNT} prompts</h1>
          <p className="text-sm" style={muted}>
            Tap a group to open it. Each prompt shows its method or source. These are writing prompts, not therapy or advice.
          </p>
        </header>

        {PROMPT_GROUPS.map((g) => (
          <details key={g.id} className="rounded-2xl p-5" style={card}>
            <summary className="cursor-pointer font-semibold">{g.title} ({g.prompts.length})</summary>
            <p className="text-sm mt-2" style={muted}>{g.about}</p>
            {g.books && (
              <details className="mt-3 text-sm">
                <summary className="cursor-pointer underline">See all {g.books.length} books</summary>
                <ul className="mt-2 space-y-1 list-disc pl-5" style={muted}>
                  {g.books.map((b) => <li key={b}>{b}</li>)}
                </ul>
              </details>
            )}
            <ul className="mt-4 space-y-4">
              {g.prompts.map((p) => (
                <li key={p.id} className="text-sm">
                  <p>{p.text}</p>
                  <p className="text-xs mt-1" style={muted}>
                    {[...new Set([p.method, p.source])]
                      .filter((part) => part !== "From your shelf" && part !== g.title && part !== "Fiction & poetry")
                      .join(" · ")}
                  </p>
                </li>
              ))}
            </ul>
          </details>
        ))}
      </div>
    </main>
  );
}
