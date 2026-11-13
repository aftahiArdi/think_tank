// Voice-memo recorder state machine. Pure: no React, no browser APIs, so
// verify/check-machines.ts can explore every reachable state of this exact code.
//
//   idle ──MIC_TAP──▶ starting ──MIC_GRANTED──▶ recording ──MIC_TAP──▶ finalizing ──PREVIEW_READY──▶ idle
//                        │ MIC_DENIED               │                       │
//                        └──────────── SHEET_CLOSED (discard) ──────────────┴──▶ idle
//
// `epoch` numbers each recording attempt. The microphone prompt and the preview
// decode finish asynchronously, possibly after the sheet was closed and a new
// attempt started; they report back with the epoch they belong to and are
// ignored if it is no longer the current one. (A phase check alone is not
// enough: close → reopen → tap puts the machine back in `starting`, and a late
// grant from the first attempt would look valid.)

export type RecPhase = "idle" | "starting" | "recording" | "finalizing";

export interface RecState {
  phase: RecPhase;
  epoch: number;
}

export type RecEvent =
  | { type: "MIC_TAP" }
  | { type: "SHEET_CLOSED" }
  | { type: "MIC_GRANTED"; epoch: number }
  | { type: "MIC_DENIED"; epoch: number }
  | { type: "PREVIEW_READY"; epoch: number };

export const REC_INITIAL: RecState = { phase: "idle", epoch: 0 };

export function recorderNext(state: RecState, event: RecEvent): RecState {
  switch (event.type) {
    case "MIC_TAP":
      if (state.phase === "idle") return { phase: "starting", epoch: state.epoch + 1 };
      if (state.phase === "recording") return { phase: "finalizing", epoch: state.epoch };
      return state; // starting / finalizing: the tap is ignored
    case "SHEET_CLOSED":
      return state.phase === "idle" ? state : { phase: "idle", epoch: state.epoch };
    case "MIC_GRANTED":
      return state.phase === "starting" && event.epoch === state.epoch
        ? { phase: "recording", epoch: state.epoch }
        : state;
    case "MIC_DENIED":
      return state.phase === "starting" && event.epoch === state.epoch
        ? { phase: "idle", epoch: state.epoch }
        : state;
    case "PREVIEW_READY":
      return state.phase === "finalizing" && event.epoch === state.epoch
        ? { phase: "idle", epoch: state.epoch }
        : state;
  }
}

/** Save is only allowed when no memo is being started, recorded or built. */
export const recorderCanSave = (state: RecState): boolean => state.phase === "idle";
