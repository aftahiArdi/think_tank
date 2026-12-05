import { CornerDownRight, Mail } from "lucide-react";

// Capsules sealed before the icons arrived have an envelope emoji saved in
// their prompt line; it is dropped here and drawn as an icon instead.
const ENVELOPE = /^\u{1F4EC}\s*/u;

/** The line above a note saying what it answers: a prompt, a capsule or a reply. */
export function PromptLine({ prompt, className = "", style }: {
  prompt?: string | null;
  className?: string;
  style?: React.CSSProperties;
}) {
  const text = prompt?.replace(ENVELOPE, "") || "Reply to past you";
  const Icon = !prompt ? CornerDownRight : text.startsWith("Time capsule") ? Mail : null;
  return (
    <p className={className} style={style}>
      {Icon && <Icon size={12} strokeWidth={2} className="inline-block align-[-1.5px] mr-1.5" aria-hidden />}
      {text}
    </p>
  );
}
