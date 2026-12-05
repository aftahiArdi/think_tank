"use client";

/** A link out of the app. Cards are links themselves, and HTML forbids a link
 *  inside a link, so inside a card this is a span that behaves like one. */
export function ExternalLink({ href, inCard, className, style, children }: {
  href: string; inCard?: boolean; className?: string; style?: React.CSSProperties; children: React.ReactNode;
}) {
  if (!inCard) {
    return <a href={href} target="_blank" rel="noopener noreferrer" className={className} style={style}>{children}</a>;
  }
  const open = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
    window.open(href, "_blank", "noopener,noreferrer");
  };
  return (
    <span role="link" tabIndex={0} onClick={open} onKeyDown={(e) => { if (e.key === "Enter") open(e); }}
      className={className} style={{ cursor: "pointer", ...style }}>
      {children}
    </span>
  );
}
