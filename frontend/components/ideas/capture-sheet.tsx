"use client";

import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import {
  REC_INITIAL,
  recorderCanSave,
  recorderNext,
  type RecEvent,
  type RecState,
} from "@/lib/machines/recorder";
import { mutate as globalMutate } from "swr";
import { useUpload } from "@/lib/hooks/use-upload";
import { useLocation } from "@/lib/hooks/use-location";
import { createIdea, transcribeAudio } from "@/lib/api";
import { TagChips } from "@/components/tags/tag-chips";
import { useTags } from "@/lib/hooks/use-tags";
import type { Tag } from "@/lib/types";
import { Camera, Pencil, Video, X, Mic, Square, Play, Pause } from "lucide-react";
import { toast } from "sonner";
import { haptics } from "@/lib/haptics";
import { useVisualViewport } from "@/lib/hooks/use-visual-viewport";

interface CaptureSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSketchOpen: () => void;
  sketchBlob: Blob | null;
  clearSketch: () => void;
  onAdd?: (
    content: string,
    categoryId?: number,
    location?: { latitude: number; longitude: number } | null,
    tags?: Tag[],
  ) => void;
  /** When the sheet opens with this true, immediately kick off a voice recording.
   * Used by the "New Voice Memo" PWA home-screen shortcut so the user can tap
   * the icon and be recording in one step. Consumed once per open. */
  autoRecord?: boolean;
  onAutoRecordConsumed?: () => void;
}

interface AudioPreview {
  file: File;
  url: string;
  duration: number; // seconds
}

// Pre-computed blob URL so typing into the textarea doesn't recreate URLs (and
// re-decode every image) on each keystroke — see comment on the render below.
interface FilePreview {
  file: File;
  url: string;
}

function formatDuration(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

const DRAFT_KEY = "tt-capture-draft";

export function CaptureSheet({
  open,
  onOpenChange,
  onSketchOpen,
  sketchBlob,
  clearSketch,
  onAdd,
  autoRecord,
  onAutoRecordConsumed,
}: CaptureSheetProps) {
  // The text being typed is mirrored to localStorage on every change, so a
  // half-written thought survives the app being closed or reclaimed by iOS.
  // It is cleared the moment the idea is handed to the outbox or the server.
  const [content, setContentState] = useState(() => {
    try {
      return (typeof window !== "undefined" && localStorage.getItem(DRAFT_KEY)) || "";
    } catch {
      return "";
    }
  });
  const setContent = useCallback((value: string) => {
    setContentState(value);
    try {
      if (value) localStorage.setItem(DRAFT_KEY, value);
      else localStorage.removeItem(DRAFT_KEY);
    } catch {
      /* storage unavailable: the draft just isn't crash-safe */
    }
  }, []);
  const [files, setFiles] = useState<FilePreview[]>([]);
  const [saving, setSaving] = useState(false);
  // Voice-memo recorder. All state decisions live in the pure reducer in
  // lib/machines/recorder.ts (model-checked by `npm run verify`); this component
  // only reports events to it and performs the side effects it allows.
  const [rec, setRecState] = useState<RecState>(REC_INITIAL);
  const recRef = useRef<RecState>(REC_INITIAL); // read inside async callbacks
  const dispatchRec = useCallback((event: RecEvent) => {
    const prev = recRef.current;
    const next = recorderNext(prev, event);
    recRef.current = next;
    if (next !== prev) setRecState(next);
    return { prev, next };
  }, []);
  const recording = rec.phase === "recording";
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [audioPreview, setAudioPreview] = useState<AudioPreview | null>(null);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [tagIds, setTagIds] = useState<number[]>([]);

  // Resolved to full Tag objects so the optimistic feed card can render its
  // pills without waiting on a refetch.
  const { tags: allTags } = useTags();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const uploadToastIdRef = useRef<string | number | undefined>(undefined);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const audioElemRef = useRef<HTMLAudioElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const { upload, uploading, uploadProgress } = useUpload();
  const { keyboardInset } = useVisualViewport();
  const { prime: primeLocation, getLatest: getLatestLocation } = useLocation();

  // Stable blob URL for the sketch preview. Without memoization, URL.createObjectURL
  // would fire on every keystroke (whole sheet re-renders), forcing a fresh decode
  // and leaking the old URL.
  const sketchUrl = useMemo(
    () => (sketchBlob ? URL.createObjectURL(sketchBlob) : null),
    [sketchBlob],
  );
  useEffect(() => {
    return () => {
      if (sketchUrl) URL.revokeObjectURL(sketchUrl);
    };
  }, [sketchUrl]);

  // Revoke all attached-file URLs when the sheet closes so they don't leak.
  // Using a ref because we only want to revoke on the open→close transition,
  // not every time `files` changes (which would revoke URLs still on screen).
  const filesRef = useRef<FilePreview[]>([]);
  filesRef.current = files;
  useEffect(() => {
    if (open) return;
    filesRef.current.forEach((f) => URL.revokeObjectURL(f.url));
  }, [open]);

  // Prime GPS the instant the capture sheet opens so a fix is usually ready
  // by the time the user taps Save. Runs in parallel with typing/recording
  // and never blocks anything — see lib/hooks/use-location.ts.
  useEffect(() => {
    if (!open) return;
    void primeLocation();
  }, [open, primeLocation]);

  // Keep upload toast percentage in sync with XHR progress
  useEffect(() => {
    if (uploading && uploadToastIdRef.current !== undefined) {
      const pct = Math.round(uploadProgress * 100);
      toast.loading(`Uploading… ${pct}%`, { id: uploadToastIdRef.current });
    }
  }, [uploading, uploadProgress]);

  // Lock body scroll while sheet is open
  useEffect(() => {
    if (open) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => { document.body.style.overflow = ""; };
  }, [open]);

  // Release mic stream when sheet closes (stream is kept alive between recordings)
  useEffect(() => {
    if (!open && streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }, [open]);

  // Stop active recording (without releasing stream) when sheet closes
  useEffect(() => {
    if (!open) {
      stopRecording(false);
    }
  }, [open]);

  // Auto-start recording when launched from the "New Voice Memo" home-screen
  // shortcut. Fires once per open, then clears the flag upstream so a manual
  // re-open doesn't re-record.
  useEffect(() => {
    if (!open || !autoRecord) return;
    void startRecording();
    onAutoRecordConsumed?.();
    // startRecording is a stable closure on this render; intentionally not in deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, autoRecord]);

  const stopRecording = useCallback((save = true) => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    const recorder = mediaRecorderRef.current;
    const active = !!recorder && recorder.state !== "inactive";
    // Do NOT stop stream tracks here — stream stays alive for next recording in this session.
    // The effect above releases the stream when the sheet closes.
    if (save && active) {
      const { prev, next } = dispatchRec({ type: "MIC_TAP" });
      // recording → finalizing: recorder.onstop builds the preview, then → idle
      if (prev.phase === "recording" && next.phase === "finalizing") recorder.stop();
    } else {
      if (active) {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        recorder.stop();
      }
      // Discard. Any mic prompt or preview still pending belongs to this
      // attempt's epoch and will be ignored by the reducer when it reports in.
      dispatchRec({ type: "SHEET_CLOSED" });
    }
    setRecordingSeconds(0);
  }, [dispatchRec]);

  const resetPlayback = () => {
    audioElemRef.current?.pause();
    audioElemRef.current = null; // next play builds a player for the current memo
    setAudioPlaying(false);
  };

  const startRecording = async () => {
    const tap = dispatchRec({ type: "MIC_TAP" });
    if (!(tap.prev.phase === "idle" && tap.next.phase === "starting")) return;
    const epoch = tap.next.epoch; // identifies this attempt in every async callback below
    try {
      // Reuse existing stream if still active; otherwise request fresh (e.g. first use or after denial)
      let stream = streamRef.current;
      if (!stream || stream.getTracks().some((t) => t.readyState === "ended")) {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
      const granted = dispatchRec({ type: "MIC_GRANTED", epoch });
      if (!(granted.prev.phase === "starting" && granted.next.phase === "recording")) {
        // Sheet was closed (or a newer attempt began) while the prompt was up.
        if (stream !== streamRef.current) stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;

      // Pick best supported format
      const mimeType = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg"]
        .find((t) => MediaRecorder.isTypeSupported(t)) || "";

      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      mediaRecorderRef.current = recorder;
      audioChunksRef.current = [];

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunksRef.current.push(e.data);
      };

      recorder.onstop = () => {
        const blob = new Blob(audioChunksRef.current, { type: recorder.mimeType || "audio/mp4" });
        const ext = recorder.mimeType?.includes("webm") ? "webm" : "m4a";
        const file = new File([blob], `voice-memo.${ext}`, { type: blob.type });
        const url = URL.createObjectURL(blob);

        // finalizing → idle, exactly once, whichever of these fires first.
        let settled = false;
        const finish = (duration: number) => {
          if (settled) return;
          settled = true;
          const ready = dispatchRec({ type: "PREVIEW_READY", epoch });
          if (!(ready.prev.phase === "finalizing" && ready.next.phase === "idle")) {
            URL.revokeObjectURL(url); // discarded (sheet closed) while finalizing
            return;
          }
          resetPlayback();
          setAudioPreview((prev) => {
            if (prev) URL.revokeObjectURL(prev.url);
            return { file, url, duration: Number.isFinite(duration) ? duration : 0 };
          });
        };

        const audio = new Audio(url);
        audio.addEventListener("loadedmetadata", () => finish(audio.duration));
        audio.addEventListener("error", () => finish(0));
        // Some browsers never report metadata for a fresh blob; don't strand the memo.
        setTimeout(() => finish(0), 1500);
        // Stream stays alive — no getTracks().stop() here
      };

      recorder.start(100);

      timerRef.current = setInterval(() => {
        setRecordingSeconds((s) => s + 1);
      }, 1000);
    } catch {
      const denied = dispatchRec({ type: "MIC_DENIED", epoch });
      // The recorder itself failed to start after the mic was granted.
      if (recRef.current.phase === "recording" && recRef.current.epoch === epoch) {
        dispatchRec({ type: "SHEET_CLOSED" });
      } else if (denied.prev === denied.next) {
        return; // stale attempt: the user has moved on, say nothing
      }
      toast.error("Microphone access denied");
    }
  };

  const handleMicPress = () => {
    if (rec.phase === "recording") stopRecording(true);
    else void startRecording(); // the reducer ignores the tap unless idle
  };

  const removeAudio = () => {
    if (audioPreview) {
      URL.revokeObjectURL(audioPreview.url);
      setAudioPreview(null);
    }
    resetPlayback();
  };

  const togglePlayback = () => {
    if (!audioPreview) return;
    if (!audioElemRef.current) {
      audioElemRef.current = new Audio(audioPreview.url);
      audioElemRef.current.onended = () => setAudioPlaying(false);
    }
    if (audioPlaying) {
      audioElemRef.current.pause();
      setAudioPlaying(false);
    } else {
      audioElemRef.current.play();
      setAudioPlaying(true);
    }
  };

  const handleSave = async () => {
    const rawFiles = files.map((f) => f.file);
    const allMediaFiles = audioPreview ? [...rawFiles, audioPreview.file] : rawFiles;
    if (!content.trim() && allMediaFiles.length === 0 && !sketchBlob) return;
    haptics.success();

    const capturedContent = content;
    const capturedFiles = allMediaFiles;
    const capturedSketch = sketchBlob;
    const capturedTagIds = tagIds;
    const capturedTags = allTags.filter((t) => capturedTagIds.includes(t.id));
    const fix = getLatestLocation();
    const location = fix
      ? { latitude: fix.latitude, longitude: fix.longitude }
      : null;

    // Text-only: close instantly via optimistic update
    if (capturedFiles.length === 0 && !capturedSketch) {
      setContent("");
      setTagIds([]);
      onOpenChange(false);
      onAdd?.(capturedContent, undefined, location, capturedTags);
      return;
    }

    setSaving(true);
    try {
      const result = await createIdea(
        capturedContent,
        undefined,
        location,
        capturedTagIds,
      );
      const ideaId = result.id;

      setContent("");
      setTagIds([]);
      files.forEach((f) => URL.revokeObjectURL(f.url));
      setFiles([]);
      setAudioPreview(null);
      resetPlayback();
      clearSketch();
      onOpenChange(false);
      setSaving(false);
      globalMutate("ideas").catch(() => {});

      const uploadFiles = [...capturedFiles];
      if (capturedSketch) {
        uploadFiles.push(new File([capturedSketch], "sketch.png", { type: "image/png" }));
      }

      const hasAudio = uploadFiles.some((f) => f.type.startsWith("audio/"));
      const toastId = toast.loading("Uploading… 0%");
      uploadToastIdRef.current = toastId;
      upload(ideaId, uploadFiles)
        .then(async () => {
          uploadToastIdRef.current = undefined;
          if (hasAudio) {
            toast.loading("Transcribing…", { id: toastId });
            try {
              await transcribeAudio(ideaId);
              toast.success("Transcribed", { id: toastId });
            } catch (e) {
              toast.error(`Transcription failed: ${e instanceof Error ? e.message : "unknown error"}`, { id: toastId });
            }
          } else {
            toast.success("Uploaded", { id: toastId });
          }
          globalMutate("ideas").catch(() => {});
        })
        .catch((e) => {
          uploadToastIdRef.current = undefined;
          toast.error(`Upload failed: ${e instanceof Error ? e.message : "unknown error"}`, { id: toastId });
        });
    } catch (e) {
      toast.error(`Failed to save: ${e instanceof Error ? e.message : "unknown error"}`);
      setSaving(false);
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files) return;
    const previews: FilePreview[] = Array.from(e.target.files).map((file) => ({
      file,
      url: URL.createObjectURL(file),
    }));
    setFiles((prev) => [...prev, ...previews]);
  };

  const canSave = !saving && !uploading && recorderCanSave(rec) &&
    (!!content.trim() || files.length > 0 || !!sketchBlob || !!audioPreview);

  if (!open) return null;

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 z-40"
        style={{ backgroundColor: "rgba(0,0,0,0.5)" }}
        onClick={() => onOpenChange(false)}
      />

      {/* Sheet — lifts above the iOS keyboard via visualViewport inset */}
      <div
        className="fixed left-0 right-0 z-50 rounded-t-2xl flex flex-col"
        style={{
          backgroundColor: "var(--background)",
          // When the keyboard is up, `innerHeight - keyboardInset` is the
          // actual visible area. Cap sheet height so it can't be taller.
          maxHeight: `calc(92dvh - ${keyboardInset}px)`,
          bottom: keyboardInset,
          borderTop: "1px solid var(--border)",
          transition: "bottom 0.15s ease, max-height 0.15s ease",
        }}
      >
        {/* Drag handle */}
        <div className="flex justify-center pt-3 pb-2 flex-shrink-0">
          <div className="w-9 h-1 rounded-full" style={{ backgroundColor: "var(--border)" }} />
        </div>

        {/* Title */}
        <div className="flex items-center justify-between px-4 pb-3 flex-shrink-0">
          <span className="text-base font-semibold" style={{ color: "var(--foreground)" }}>New Idea</span>
          <button
            onClick={() => onOpenChange(false)}
            className="w-7 h-7 rounded-full flex items-center justify-center"
            style={{ backgroundColor: "var(--muted)" }}
          >
            <X size={14} style={{ color: "var(--muted-foreground)" }} />
          </button>
        </div>

        {/* Scrollable content */}
        <div className="overflow-y-auto flex-1 px-4 pb-6 space-y-4"
          style={{ paddingBottom: "max(24px, env(safe-area-inset-bottom))" }}>
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="What's on your mind?"
            autoFocus
            rows={4}
            inputMode="text"
            autoCapitalize="sentences"
            autoCorrect="on"
            spellCheck
            enterKeyHint="enter"
            className="w-full resize-none rounded-xl p-3.5 text-sm outline-none leading-relaxed"
            style={{
              backgroundColor: "var(--card)",
              color: "var(--foreground)",
              border: "1px solid var(--border)",
            }}
          />

          {/* File previews */}
          {(files.length > 0 || sketchBlob) && (
            <div className="flex gap-2 overflow-x-auto pb-1">
              {files.map((f, i) => (
                <div key={f.url} className="relative flex-shrink-0 w-20 h-20">
                  {f.file.type.startsWith("image/") ? (
                    <img src={f.url} alt="" className="w-20 h-20 rounded-xl object-cover" />
                  ) : (
                    <div className="w-20 h-20 rounded-xl flex items-center justify-center text-2xl"
                      style={{ backgroundColor: "var(--card)" }}>🎥</div>
                  )}
                  <button
                    onClick={() =>
                      setFiles((prev) => {
                        const removed = prev[i];
                        if (removed) URL.revokeObjectURL(removed.url);
                        return prev.filter((_, j) => j !== i);
                      })
                    }
                    className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full flex items-center justify-center"
                    style={{ backgroundColor: "var(--muted-foreground)", color: "var(--background)" }}
                  >
                    <X size={10} />
                  </button>
                </div>
              ))}
              {sketchBlob && sketchUrl && (
                <div className="relative flex-shrink-0 w-20 h-20">
                  <img src={sketchUrl} alt="sketch"
                    className="w-20 h-20 rounded-xl object-cover" style={{ backgroundColor: "#111" }} />
                  <button
                    onClick={clearSketch}
                    className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full flex items-center justify-center"
                    style={{ backgroundColor: "var(--muted-foreground)", color: "var(--background)" }}
                  >
                    <X size={10} />
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Audio preview */}
          {audioPreview && (
            <div
              className="flex items-center gap-3 px-3 py-2.5 rounded-xl"
              style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
            >
              <button
                onClick={togglePlayback}
                className="w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0"
                style={{ backgroundColor: "var(--primary)" }}
              >
                {audioPlaying
                  ? <Pause size={14} style={{ color: "var(--primary-foreground)" }} />
                  : <Play size={14} style={{ color: "var(--primary-foreground)" }} />}
              </button>
              <div className="flex-1 min-w-0">
                <div className="text-xs font-medium" style={{ color: "var(--foreground)" }}>Voice Memo</div>
                <div className="text-xs" style={{ color: "var(--muted-foreground)" }}>
                  {formatDuration(audioPreview.duration)}
                </div>
              </div>
              <button onClick={removeAudio}>
                <X size={14} style={{ color: "var(--muted-foreground)" }} />
              </button>
            </div>
          )}

          {/* Recording indicator */}
          {recording && (
            <div
              className="flex items-center gap-3 px-3 py-2.5 rounded-xl"
              style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
            >
              <div className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{
                backgroundColor: "#ef4444",
                animation: "pulse 1s ease-in-out infinite",
              }} />
              <span className="flex-1 text-sm font-medium tabular-nums" style={{ color: "var(--foreground)" }}>
                {formatDuration(recordingSeconds)}
              </span>
              <span className="text-xs" style={{ color: "var(--muted-foreground)" }}>Recording…</span>
            </div>
          )}

          {/* Tags — renders nothing until the user has created some, so an
              empty tag list costs zero height in the capture path. */}
          <TagChips mode="select" value={tagIds} onChange={setTagIds} />

          {/* Media buttons */}
          <div className="flex gap-2">
            {[
              { label: "Photo", icon: Camera, action: () => fileInputRef.current?.click() },
              { label: "Sketch", icon: Pencil, action: onSketchOpen },
              { label: "Video", icon: Video, action: () => videoInputRef.current?.click() },
              {
                label: recording ? "Stop" : "Voice",
                icon: recording ? Square : Mic,
                action: handleMicPress,
                active: recording,
              },
            ].map(({ label, icon: Icon, action, active }) => (
              <button
                key={label}
                onClick={action}
                className="flex-1 flex flex-col items-center gap-1.5 py-3 rounded-xl"
                style={{
                  backgroundColor: active ? "rgba(239,68,68,0.15)" : "var(--card)",
                  border: `1px solid ${active ? "#ef4444" : "var(--border)"}`,
                }}
              >
                <Icon
                  size={18}
                  style={{ color: active ? "#ef4444" : "var(--muted-foreground)" }}
                />
                <span className="text-[10px] font-medium" style={{ color: active ? "#ef4444" : "var(--muted-foreground)" }}>
                  {label}
                </span>
              </button>
            ))}
          </div>

          <input ref={fileInputRef} type="file" accept="image/*,image/heic,image/heif" multiple onChange={handleFileSelect} className="hidden" />
          <input ref={videoInputRef} type="file" accept="video/*" onChange={handleFileSelect} className="hidden" />

          {/* Save */}
          <button
            onClick={handleSave}
            disabled={!canSave}
            className="w-full py-3.5 rounded-xl text-sm font-semibold"
            style={{
              backgroundColor: canSave ? "var(--foreground)" : "var(--muted)",
              color: canSave ? "var(--background)" : "var(--muted-foreground)",
              transition: "background-color 0.15s ease",
            }}
          >
            {saving || uploading ? "Saving…" : "Save Idea"}
          </button>
        </div>
      </div>
    </>
  );
}
