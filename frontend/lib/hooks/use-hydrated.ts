import { useSyncExternalStore } from "react";

const never = () => () => {};

/** False while React is matching the server's HTML, true from then on (and
 *  immediately on client-side navigation). Anything read from the phone's
 *  storage must wait for this, or the first render differs from the server's
 *  and React throws the page away and redraws it (error #418). */
export function useHydrated(): boolean {
  return useSyncExternalStore(never, () => true, () => false);
}
