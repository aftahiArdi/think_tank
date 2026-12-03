/** Back to wherever you were. A page opened directly (from a notification or a
 *  shared link) has nothing behind it, so it goes home instead of nowhere. */
export function goBack(router: { back(): void; push(href: string): void }, fallback = "/") {
  if (window.history.length > 1) router.back();
  else router.push(fallback);
}
