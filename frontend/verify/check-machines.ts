/* Exhaustive model check of the app's client-side state machines.
 *
 *     npm run verify
 *
 * Imports the real reducers from lib/machines (the same code the app runs) and
 * puts each one in a small model of its environment: the user tapping, the
 * microphone prompt resolving late, the network dropping requests or losing
 * responses, the app being closed mid-send. It then explores EVERY reachable
 * state breadth-first (finite, so the search is complete, not sampled) and
 * checks the invariants in each. A violation prints the shortest path to it.
 */
import { REC_INITIAL, recorderCanSave, recorderNext, type RecState } from "../lib/machines/recorder";
import { outboxNext, outboxNextToSend, type OutboxEntry } from "../lib/machines/outbox";

type Step<S> = { label: string; next: S };

function explore<S>(
  name: string,
  initial: S,
  steps: (s: S) => Step<S>[],
  invariant: (s: S) => string | null,
  isRest?: (s: S) => boolean,
): { ok: boolean; states: number; transitions: number; trace?: string[]; error?: string } {
  const key = (s: S) => JSON.stringify(s);
  const parent = new Map<string, { from: string | null; label: string }>();
  const graph = new Map<string, string[]>();
  const states = new Map<string, S>();
  const queue: S[] = [initial];
  parent.set(key(initial), { from: null, label: "" });
  states.set(key(initial), initial);
  let transitions = 0;
  const traceTo = (k: string) => {
    const out: string[] = [];
    for (let cur = parent.get(k)!; cur.from !== null; cur = parent.get(cur.from)!) out.push(cur.label);
    return out.reverse();
  };
  while (queue.length) {
    const s = queue.shift()!;
    const k = key(s);
    const succ: string[] = [];
    for (const { label, next } of steps(s)) {
      transitions++;
      const nk = key(next);
      succ.push(nk);
      if (parent.has(nk)) continue;
      parent.set(nk, { from: k, label });
      states.set(nk, next);
      const error = invariant(next);
      if (error) return { ok: false, states: parent.size, transitions, trace: traceTo(nk), error };
      queue.push(next);
    }
    graph.set(k, succ);
  }
  if (isRest) {
    // Liveness: a resting state must be reachable from every state (no dead ends).
    const good = new Set([...graph.keys()].filter((k) => isRest(states.get(k)!)));
    for (let changed = true; changed; ) {
      changed = false;
      for (const [k, succ] of graph) {
        if (!good.has(k) && succ.some((n) => good.has(n))) {
          good.add(k);
          changed = true;
        }
      }
    }
    const stuck = [...graph.keys()].find((k) => !good.has(k));
    if (stuck) return { ok: false, states: graph.size, transitions, trace: traceTo(stuck), error: `${name}: dead-end state` };
  }
  return { ok: true, states: graph.size, transitions };
}

// ───────────────────────── Recorder ─────────────────────────
// World = the reducer's state + what the browser is doing behind its back.
interface RecWorld {
  rec: RecState;
  pendingMic: number[]; // getUserMedia prompts still open, by attempt epoch
  pendingPreview: number[]; // previews still decoding, by attempt epoch
  activeRecorders: number; // MediaRecorders currently capturing audio
}
const MAX_ATTEMPTS = 4;

function recorderSteps(w: RecWorld): Step<RecWorld>[] {
  const out: Step<RecWorld>[] = [];
  const without = (xs: number[], x: number) => {
    const i = xs.indexOf(x);
    return [...xs.slice(0, i), ...xs.slice(i + 1)];
  };

  if (w.rec.phase !== "idle" || w.rec.epoch < MAX_ATTEMPTS) {
    const next = recorderNext(w.rec, { type: "MIC_TAP" });
    const nw: RecWorld = { ...w, rec: next };
    if (w.rec.phase === "idle" && next.phase === "starting") nw.pendingMic = [...w.pendingMic, next.epoch];
    if (w.rec.phase === "recording" && next.phase === "finalizing") {
      nw.activeRecorders = w.activeRecorders - 1;
      nw.pendingPreview = [...w.pendingPreview, next.epoch];
    }
    out.push({ label: "tap mic", next: nw });
  }
  {
    const next = recorderNext(w.rec, { type: "SHEET_CLOSED" });
    out.push({
      label: "close sheet",
      next: { ...w, rec: next, activeRecorders: w.rec.phase === "recording" ? w.activeRecorders - 1 : w.activeRecorders },
    });
  }
  for (const epoch of new Set(w.pendingMic)) {
    const granted = recorderNext(w.rec, { type: "MIC_GRANTED", epoch });
    out.push({
      label: `mic granted (attempt ${epoch})`,
      next: {
        ...w,
        rec: granted,
        pendingMic: without(w.pendingMic, epoch),
        // The glue only builds a MediaRecorder when the reducer accepted the grant.
        activeRecorders: w.activeRecorders + (granted.phase === "recording" && w.rec.phase === "starting" ? 1 : 0),
      },
    });
    out.push({
      label: `mic denied (attempt ${epoch})`,
      next: { ...w, rec: recorderNext(w.rec, { type: "MIC_DENIED", epoch }), pendingMic: without(w.pendingMic, epoch) },
    });
  }
  for (const epoch of new Set(w.pendingPreview)) {
    out.push({
      label: `preview ready (attempt ${epoch})`,
      next: { ...w, rec: recorderNext(w.rec, { type: "PREVIEW_READY", epoch }), pendingPreview: without(w.pendingPreview, epoch) },
    });
  }
  return out;
}

function recorderInvariant(w: RecWorld): string | null {
  if (w.activeRecorders < 0 || w.activeRecorders > 1) return `R1 ${w.activeRecorders} recorders capturing at once`;
  if ((w.activeRecorders === 1) !== (w.rec.phase === "recording"))
    return `R2 phase is ${w.rec.phase} but ${w.activeRecorders} recorder(s) capturing`;
  if (recorderCanSave(w.rec) && w.rec.phase !== "idle") return "R3 Save enabled while a memo is in progress";
  if (w.rec.phase === "starting" && !w.pendingMic.includes(w.rec.epoch)) return "R4 stuck in starting: nothing will ever resolve it";
  if (w.rec.phase === "finalizing" && !w.pendingPreview.includes(w.rec.epoch)) return "R4 stuck in finalizing: nothing will ever resolve it";
  return null;
}

// ───────────────────────── Outbox ─────────────────────────
interface Req {
  clientId: string;
  attached: boolean; // false once the app that sent it has been closed
}
interface OutboxWorld {
  entries: readonly OutboxEntry<null>[];
  captured: string[]; // every thought the user ever wrote
  discarded: string[]; // rejected ones the user chose to drop
  server: Record<string, number>; // clientId -> rows stored
  requests: Req[]; // in the network right now
}
const CAPTURES = ["a", "b"];
const MAX_SENDS = 3;

function outboxSteps(idempotentServer: boolean) {
  return (w: OutboxWorld): Step<OutboxWorld>[] => {
    const out: Step<OutboxWorld>[] = [];
    const store = (id: string) => ({
      ...w.server,
      [id]: idempotentServer ? 1 : (w.server[id] ?? 0) + 1,
    });
    const drop = (i: number) => [...w.requests.slice(0, i), ...w.requests.slice(i + 1)];

    const fresh = CAPTURES.find((c) => !w.captured.includes(c));
    if (fresh)
      out.push({
        label: `capture "${fresh}"`,
        next: { ...w, captured: [...w.captured, fresh], entries: outboxNext(w.entries, { type: "ENQUEUE", clientId: fresh, payload: null }) },
      });

    const toSend = outboxNextToSend(w.entries);
    if (toSend && toSend.attempts < MAX_SENDS)
      out.push({
        label: `send "${toSend.clientId}"`,
        next: {
          ...w,
          entries: outboxNext(w.entries, { type: "SEND_START", clientId: toSend.clientId }),
          requests: [...w.requests, { clientId: toSend.clientId, attached: true }],
        },
      });

    w.requests.forEach((r, i) => {
      const settle = (type: "SEND_OK" | "SEND_RETRY") =>
        r.attached ? outboxNext(w.entries, { type, clientId: r.clientId }) : w.entries;
      out.push({ label: `request "${r.clientId}" lost before the server`, next: { ...w, requests: drop(i), entries: settle("SEND_RETRY") } });
      out.push({ label: `request "${r.clientId}" stored, response delivered`, next: { ...w, requests: drop(i), server: store(r.clientId), entries: settle("SEND_OK") } });
      out.push({ label: `request "${r.clientId}" stored, response lost`, next: { ...w, requests: drop(i), server: store(r.clientId), entries: settle("SEND_RETRY") } });
      if (!w.server[r.clientId])
        out.push({
          label: `request "${r.clientId}" rejected by the server`,
          next: {
            ...w,
            requests: drop(i),
            entries: r.attached ? outboxNext(w.entries, { type: "SEND_REJECTED", clientId: r.clientId, error: "400" }) : w.entries,
          },
        });
    });

    if (w.requests.some((r) => r.attached) || w.entries.some((e) => e.status === "sending"))
      out.push({
        label: "app closed and reopened",
        next: { ...w, requests: w.requests.map((r) => ({ ...r, attached: false })), entries: outboxNext(w.entries, { type: "RESTORED" }) },
      });

    for (const e of w.entries)
      if (e.status === "rejected")
        out.push({
          label: `user discards rejected "${e.clientId}"`,
          next: { ...w, discarded: [...w.discarded, e.clientId], entries: outboxNext(w.entries, { type: "DISCARD", clientId: e.clientId }) },
        });
    return out;
  };
}

function outboxInvariant(w: OutboxWorld): string | null {
  for (const id of Object.keys(w.server)) if (w.server[id] > 1) return `O1 "${id}" stored ${w.server[id]} times on the server`;
  for (const id of w.captured) {
    const inOutbox = w.entries.some((e) => e.clientId === id);
    if (!inOutbox && !w.server[id] && !w.discarded.includes(id)) return `O2 capture "${id}" was lost: not in the outbox, not on the server`;
  }
  const sending = w.entries.filter((e) => e.status === "sending");
  if (sending.length > 1) return "O3 two sends in flight at once";
  for (const e of sending)
    if (w.requests.filter((r) => r.attached && r.clientId === e.clientId).length !== 1)
      return `O3 "${e.clientId}" is marked sending but has no live request (it would never be retried)`;
  if (w.entries.some((e) => e.status === "queued") && !sending.length && !outboxNextToSend(w.entries)) return "O4 queued capture can never be sent";
  return null;
}

// ───────────────────────── Run ─────────────────────────
let failed = false;
function report(name: string, r: ReturnType<typeof explore>, expectViolation = false) {
  if (r.ok && !expectViolation) console.log(`OK   ${name}: ${r.states} reachable states, ${r.transitions} transitions, complete search`);
  else if (!r.ok && expectViolation) console.log(`OK   ${name}: checker correctly finds the bug -> ${r.error}`);
  else {
    failed = true;
    console.log(`FAIL ${name}: ${r.ok ? "expected a violation but found none (checker has no teeth)" : r.error}`);
    for (const step of r.trace ?? []) console.log(`       ${step}`);
  }
}

report(
  "recorder (R1 one recorder, R2 phase matches reality, R3 save gating, R4 never stuck, no dead ends)",
  explore<RecWorld>("recorder", { rec: REC_INITIAL, pendingMic: [], pendingPreview: [], activeRecorders: 0 }, recorderSteps, recorderInvariant, (w) => w.rec.phase === "idle"),
);
const outboxStart: OutboxWorld = { entries: [], captured: [], discarded: [], server: {}, requests: [] };
report(
  "outbox (O1 no duplicates, O2 no capture ever lost, O3 one send at a time, O4 nothing unsendable)",
  explore<OutboxWorld>("outbox", outboxStart, outboxSteps(true), outboxInvariant),
);
// Self-test: remove the server's de-duplication and the checker must object.
report("outbox self-test (server without client_id de-duplication)", explore<OutboxWorld>("outbox", outboxStart, outboxSteps(false), outboxInvariant), true);

process.exit(failed ? 1 : 0);
