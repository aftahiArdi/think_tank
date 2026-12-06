/** Back to wherever you were.
 *
 *  Only steps back through browser history when the page behind is part of
 *  this same app session. If this page was loaded directly (opened by its
 *  address, refreshed, a notification or a shared link), the entry behind it
 *  is another page load: going there reloads the whole app and stops a song
 *  that is playing. Then it moves to `fallback` inside the app instead. */
let inAppNavigations = 0;

/** Called by the layout on every client-side route change after the first. */
export function noteInAppNavigation() {
  inAppNavigations++;
}

export function goBack(router: { back(): void; push(href: string): void }, fallback = "/") {
  if (inAppNavigations > 0 && window.history.length > 1) router.back();
  else router.push(fallback);
}
