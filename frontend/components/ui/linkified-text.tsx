"use client";

import { ExternalLink } from "@/components/ui/external-link";

// Same rule as idea-card.tsx and links.py: http(s) only, trailing punctuation left out.
const URL_REGEX = /https?:\/\/[^\s<>"]+[^\s<>".,;:!?)]/g;

/** Text with its links made tappable. `inCard` when it sits inside a card that
 *  is itself a link (opens the link without also opening the card). */
export function LinkifiedText({ text, inCard }: { text: string; inCard?: boolean }) {
  const parts: React.ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(URL_REGEX)) {
    const at = match.index ?? 0;
    if (at > last) parts.push(text.slice(last, at));
    parts.push(
      <ExternalLink key={at} href={match[0]} inCard={inCard} className="underline break-all"
        style={{ color: "var(--primary, #6366f1)" }}>
        {match[0]}
      </ExternalLink>,
    );
    last = at + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}
