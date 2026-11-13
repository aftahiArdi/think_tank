// Offline capture outbox state machine. Pure: no storage, no network, so
// verify/check-machines.ts can explore every reachable state of this exact code.
//
// Each captured thought is an entry that stays in the outbox until the server
// has confirmed it:
//
//   (captured) ──ENQUEUE──▶ queued ──SEND_START──▶ sending ──SEND_OK──▶ (removed: it is on the server)
//                              ▲                      │
//                              └── SEND_RETRY ────────┤   offline, timeout, 5xx, signed out
//                              └── RESTORED ──────────┘   app was closed mid-send
//                                                     └─ SEND_REJECTED ─▶ rejected ──DISCARD──▶ (removed)
//
// The rule the whole design hangs on: the ONLY ways out of the outbox are
// SEND_OK (server has it) and DISCARD of a rejected entry (the user's choice).
// A retry may reach the server twice; the server stores a clientId once.

export type OutboxStatus = "queued" | "sending" | "rejected";

export interface OutboxEntry<P = unknown> {
  clientId: string;
  status: OutboxStatus;
  attempts: number;
  error?: string;
  payload: P;
}

export type OutboxEvent<P = unknown> =
  | { type: "ENQUEUE"; clientId: string; payload: P }
  | { type: "SEND_START"; clientId: string }
  | { type: "SEND_OK"; clientId: string }
  | { type: "SEND_RETRY"; clientId: string }
  | { type: "SEND_REJECTED"; clientId: string; error: string }
  | { type: "RESTORED" }
  | { type: "DISCARD"; clientId: string };

export function outboxNext<P>(
  entries: readonly OutboxEntry<P>[],
  event: OutboxEvent<P>,
): readonly OutboxEntry<P>[] {
  const patch = (
    clientId: string,
    from: OutboxStatus,
    change: (e: OutboxEntry<P>) => OutboxEntry<P> | null,
  ) => {
    if (!entries.some((e) => e.clientId === clientId && e.status === from)) return entries;
    return entries.flatMap((e) => {
      if (e.clientId !== clientId) return [e];
      const next = change(e);
      return next ? [next] : [];
    });
  };

  switch (event.type) {
    case "ENQUEUE":
      if (entries.some((e) => e.clientId === event.clientId)) return entries;
      return [
        ...entries,
        { clientId: event.clientId, status: "queued", attempts: 0, payload: event.payload },
      ];
    case "SEND_START":
      // One request in flight at a time: captures reach the server in the order
      // they were written, and an entry can never have two sends racing.
      if (entries.some((e) => e.status === "sending")) return entries;
      return patch(event.clientId, "queued", (e) => ({
        ...e,
        status: "sending",
        attempts: e.attempts + 1,
      }));
    case "SEND_OK":
      return patch(event.clientId, "sending", () => null);
    case "SEND_RETRY":
      return patch(event.clientId, "sending", (e) => ({ ...e, status: "queued" }));
    case "SEND_REJECTED":
      return patch(event.clientId, "sending", (e) => ({
        ...e,
        status: "rejected",
        error: event.error,
      }));
    case "RESTORED":
      // Whatever was mid-send when the app closed has no one waiting for its
      // answer any more. Send it again; the server de-duplicates by clientId.
      return entries.some((e) => e.status === "sending")
        ? entries.map((e) => (e.status === "sending" ? { ...e, status: "queued" } : e))
        : entries;
    case "DISCARD":
      return patch(event.clientId, "rejected", () => null);
  }
}

/** The entry to send next: the oldest queued one, and only if nothing is in flight. */
export function outboxNextToSend<P>(entries: readonly OutboxEntry<P>[]): OutboxEntry<P> | undefined {
  if (entries.some((e) => e.status === "sending")) return undefined;
  return entries.find((e) => e.status === "queued");
}
