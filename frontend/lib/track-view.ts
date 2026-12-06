// Anonymous screen-visit counter for the admin console (operations.py stores
// only the screen name and the hour, never who or which note).
export type Screen =
  | "ideas" | "search" | "feed" | "library" | "rewind" | "stats"
  | "note" | "post" | "day" | "wrapped";

let last: { screen: Screen; at: number } | null = null;
let hiddenAt = 0;
let current: Screen | null = null;

function send(screen: Screen) {
  const now = Date.now();
  // A re-render or a quick back-and-forth is one visit, not several.
  if (last && last.screen === screen && now - last.at < 3000) return;
  last = { screen, at: now };
  fetch("/api/flask/ops/view", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ screen }),
    keepalive: true,
  }).catch(() => {});
}

export function trackView(screen: Screen) {
  current = screen;
  send(screen);
}

// Coming back to the app after 30 s away counts as a new visit to the screen
// it reopens on.
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") hiddenAt = Date.now();
    else if (current && hiddenAt && Date.now() - hiddenAt > 30_000) {
      last = null;
      send(current);
    }
  });
}
