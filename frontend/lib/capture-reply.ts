// Every reply (in a thread, or "reply to past you" in Rewind) records where it
// was written. Saving never waits for the GPS: if no fix is ready yet, the reply
// goes to the outbox at once and the location is filled in when both the fix and
// the server's id have arrived. (If the app is closed in those few seconds, that
// one reply stays without a location.)

import { fillIdeaLocation } from "@/lib/api";
import { fetchFix, latestFix } from "@/lib/hooks/use-location";
import { enqueueCapture, onCaptureSynced, type CapturePayload } from "@/lib/outbox-store";

export function enqueueReply(payload: Omit<CapturePayload, "location">) {
  const now = latestFix();
  const location = now ? { latitude: now.latitude, longitude: now.longitude } : null;
  const clientId = enqueueCapture({ ...payload, location });
  if (location) return;

  const saved = new Promise<number>((resolve) => {
    const stop = onCaptureSynced((entry, ideaId) => {
      if (entry.clientId !== clientId) return;
      stop();
      resolve(ideaId);
    });
  });
  void fetchFix().then(async (fix) => {
    if (!fix) return;
    await fillIdeaLocation(await saved, fix.latitude, fix.longitude).catch(() => {});
  });
}
