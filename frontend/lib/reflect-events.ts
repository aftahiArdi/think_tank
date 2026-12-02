// Tiny window-event bridge so any component (feed, stats, recap) can open the
// full-screen reflection surfaces owned by HomeClient without prop drilling.

export type ReflectEvent =
  | { type: "rewind" }
  | { type: "wrapped"; month?: string }
  | { type: "capture"; prompt?: string };

const NAME = "tt-reflect";

export function openReflect(detail: ReflectEvent) {
  window.dispatchEvent(new CustomEvent<ReflectEvent>(NAME, { detail }));
}

export function onReflect(handler: (e: ReflectEvent) => void): () => void {
  const listener = (e: Event) => handler((e as CustomEvent<ReflectEvent>).detail);
  window.addEventListener(NAME, listener);
  return () => window.removeEventListener(NAME, listener);
}
