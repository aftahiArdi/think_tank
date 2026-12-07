"use client";

import { ExternalLink } from "@/components/ui/external-link";
import { findLinks } from "@/lib/links";

/** Text with its links made tappable. `inCard` when it sits inside a card that
 *  is itself a link (opens the link without also opening the card). */
export function LinkifiedText({ text, inCard }: { text: string; inCard?: boolean }) {
  const parts: React.ReactNode[] = [];
  let last = 0;
  for (const link of findLinks(text)) {
    if (link.start > last) parts.push(text.slice(last, link.start));
    parts.push(
      <ExternalLink key={link.start} href={link.href} inCard={inCard} className="underline break-all"
        style={{ color: "var(--primary, #6366f1)" }}>
        {link.text}
      </ExternalLink>,
    );
    last = link.end;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}
