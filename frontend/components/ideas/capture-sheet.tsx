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
import { createCapsule, createIdea } from "@/lib/api";
import { TagChips } from "@/components/tags/tag-chips";
import { useTags } from "@/lib/hooks/use-tags";
import type { Tag } from "@/lib/types";
import { Camera, Pencil, Video, X, Mic, Square, Play, Pause, ImagePlus, Plus, Lock, Paperclip, Music2, FileText } from "lucide-react";
import { ATTACH_ACCEPT, attachmentKind } from "@/lib/media";
import { CAPSULE_OPTIONS, prettyDay, unlockDate } from "@/lib/capsule";
import { toast } from "sonner";
import { haptics } from "@/lib/haptics";
import { useVisualViewport } from "@/lib/hooks/use-visual-viewport";
import { useFileDrop, isAttachable, normalizeType } from "@/lib/hooks/use-file-drop";
import { SmearCaret } from "./smear-caret";
import { PromptCard } from "./prompt-card";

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
    extras?: { parentId?: number; prompt?: string },
  ) => void;
  /** Open with this reflection prompt already chosen (Wrapped, ?prompt= links). */
  initialPrompt?: string | null;
  onInitialPromptConsumed?: () => void;
  /** When the sheet opens with this true, immediately kick off a voice recording.
   * Used by the "New Voice Memo" PWA home-screen shortcut so the user can tap
   * the icon and be recording in one step. Consumed once per open. */
  autoRecord?: boolean;
  onAutoRecordConsumed?: () => void;
  /** Files dragged onto the window open the sheet with them attached. Turned
   * off while another full-screen surface (the sketch pad) is up. */
  acceptDrops?: boolean;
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
// The chosen prompt and tags ride along with the text draft.
const DRAFT_META_KEY = "tt-capture-draft-meta";
/** Set while the sheet is open; if the page dies with it set, the home screen
 *  reopens the sheet on the next launch (see home-client). */
export const CAPTURE_OPEN_KEY = "tt-capture-open";

function readDraftMeta(): { prompt: string | null; tagIds: number[]; seal: number | null } {
  try {
    const m = JSON.parse((typeof window !== "undefined" && localStorage.getItem(DRAFT_META_KEY)) || "{}");
    return {
      prompt: typeof m.prompt === "string" ? m.prompt : null,
      tagIds: Array.isArray(m.tagIds) ? m.tagIds.filter((n: unknown) => typeof n === "number") : [],
      seal: typeof m.seal === "number" ? m.seal : null,
    };
  } catch {
    return { prompt: null, tagIds: [], seal: null };
  }
}

/** True when there's an unsent capture draft on this device. */
export function hasCaptureDraft(): boolean {
  try {
    const m = readDraftMeta();
    return !!(localStorage.getItem(DRAFT_KEY) || m.prompt || m.tagIds.length);
  } catch {
    return false;
  }
}

/** Thumbnail for a not-yet-uploaded image. Only Safari can decode HEIC, so
 * elsewhere a labelled tile stands in; the server converts it to JPEG on upload. */
function AttachmentImage({ src, name }: { src: string; name: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    const ext = name.split(".").pop()?.toUpperCase() || "IMAGE";
    return (
      <div className="w-full h-full flex flex-col items-center justify-center gap-1 px-1.5 text-center"
        style={{ color: "var(--muted-foreground)" }}>
        <ImagePlus size={18} />
        <span className="text-[10px] font-semibold tracking-wide">{ext}</span>
        <span className="text-[9px] leading-tight opacity-80">Preview after upload</span>
      </div>
    );
  }
  return (
    <img src={src} alt="" className="w-full h-full object-cover" draggable={false}
      onError={() => setFailed(true)} />
  );
}

export function CaptureSheet({
  open,
  onOpenChange,
  onSketchOpen,
  sketchBlob,
  clearSketch,
  onAdd,
  autoRecord,
  onAutoRecordConsumed,
  acceptDrops = true,
  initialPrompt,
  onInitialPromptConsumed,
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
  const [tagIds, setTagIds] = useState<number[]>(() => readDraftMeta().tagIds);
  // The reflection prompt this note answers, once the user taps one to use it.
  const [prompt, setPrompt] = useState<string | null>(() => readDraftMeta().prompt);
  // Months until a time capsule opens; null = a normal note.
  const [seal, setSeal] = useState<number | null>(() => readDraftMeta().seal);
  const [sealPicker, setSealPicker] = useState(false);
  useEffect(() => {
    try {
      if (prompt || tagIds.length || seal) localStorage.setItem(DRAFT_META_KEY, JSON.stringify({ prompt, tagIds, seal }));
      else localStorage.removeItem(DRAFT_META_KEY);
    } catch {
      /* storage unavailable */
    }
  }, [prompt, tagIds, seal]);
  // A restored draft opens with the caret at the end, ready to keep writing.
  useEffect(() => {
    if (!open) return;
    const id = requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el && el.value) el.setSelectionRange(el.value.length, el.value.length);
    });
    return () => cancelAnimationFrame(id);
  }, [open]);
  // Remember that the sheet is open (cleared only when it actually closes, not
  // on first mount, so home-client can still read it after a crash/reload).
  const wasOpen = useRef(false);
  useEffect(() => {
    try {
      if (open) localStorage.setItem(CAPTURE_OPEN_KEY, "1");
      else if (wasOpen.current) localStorage.removeItem(CAPTURE_OPEN_KEY);
    } catch {
      /* storage unavailable */
    }
    wasOpen.current = open;
  }, [open]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (open && initialPrompt) {
      setPrompt(initialPrompt);
      onInitialPromptConsumed?.();
    }
  }, [open, initialPrompt, onInitialPromptConsumed]);

  // Resolved to full Tag objects so the optimistic feed card can render its
  // pills without waiting on a refetch.
  const { tags: allTags } = useTags();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const attachInputRef = useRef<HTMLInputElement>(null);
  const uploadToastIdRef = useRef<string | number | undefined>(undefined);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const audioElemRef = useRef<HTMLAudioElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const { upload, uploading, uploadProgress } = useUpload();
  const { keyboardInset, visibleHeight } = useVisualViewport();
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

  // Attachments survive the sheet closing (e.g. a detour to the sketch pad, or
  // dismissing by accident) just like the text draft does, so their preview
  // URLs are only revoked on removal, on save, or when the component unmounts.
  const filesRef = useRef<FilePreview[]>([]);
  filesRef.current = files;
  useEffect(() => () => {
    filesRef.current.forEach((f) => URL.revokeObjectURL(f.url));
  }, []);

  // Single entry point for every way a file can arrive: picker, drag-and-drop
  // onto the window, or clipboard paste.
  const addFiles = useCallback((incoming: File[]) => {
    const accepted = incoming.filter(isAttachable).map(normalizeType);
    const rejected = incoming.length - accepted.length;
    if (rejected > 0) {
      toast.error(
        accepted.length
          ? `Skipped ${rejected} file${rejected > 1 ? "s" : ""}: that kind of file can't be attached`
          : "That kind of file can't be attached. Photos, videos, audio, PDFs and documents can.",
      );
    }
    if (accepted.length === 0) return false;
    haptics.tap();
    setFiles((prev) => [
      ...prev,
      ...accepted.map((file) => ({ file, url: URL.createObjectURL(file) })),
    ]);
    return true;
  }, []);

  const dragging = useFileDrop((dropped) => {
    if (addFiles(dropped) && !open) onOpenChange(true);
  }, acceptDrops);

  // Paste images straight from the clipboard (screenshots, "Copy Image").
  // Plain-text pastes are left alone so they land in the textarea as usual.
  useEffect(() => {
    if (!open) return;
    const onPaste = (e: ClipboardEvent) => {
      const pasted = Array.from(e.clipboardData?.files ?? []).filter(isAttachable);
      if (pasted.length === 0) return;
      if (!e.clipboardData?.types.includes("text/plain")) e.preventDefault();
      addFiles(pasted);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [open, addFiles]);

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
    const capturedPrompt = prompt ?? undefined;

    // Time capsule: text only, straight to the server (no outbox). The draft
    // is only cleared once the server has it, so a failure loses nothing.
    if (seal) {
      if (!content.trim()) return;
      const until = unlockDate(seal);
      setSaving(true);
      try {
        await createCapsule(content, until, capturedPrompt);
        setContent("");
        setTagIds([]);
        setPrompt(null);
        setSeal(null);
        setSealPicker(false);
        onOpenChange(false);
        globalMutate("capsules").catch(() => {});
        toast.success(`Sealed until ${prettyDay(until)}`, { icon: <Lock size={16} /> });
      } catch (e) {
        toast.error(`Couldn't seal it: ${e instanceof Error ? e.message : "unknown error"}`);
      } finally {
        setSaving(false);
      }
      return;
    }
    const fix = getLatestLocation();
    const location = fix
      ? { latitude: fix.latitude, longitude: fix.longitude }
      : null;

    // Text-only: close instantly via optimistic update
    if (capturedFiles.length === 0 && !capturedSketch) {
      setContent("");
      setTagIds([]);
      setPrompt(null);
      onOpenChange(false);
      onAdd?.(capturedContent, undefined, location, capturedTags, { prompt: capturedPrompt });
      return;
    }

    setSaving(true);
    try {
      const result = await createIdea(
        capturedContent,
        undefined,
        location,
        capturedTagIds,
        capturedPrompt,
      );
      const ideaId = result.id;

      setContent("");
      setTagIds([]);
      setPrompt(null);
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

      const toastId = toast.loading("Uploading… 0%");
      uploadToastIdRef.current = toastId;
      upload(ideaId, uploadFiles)
        .then(() => {
          uploadToastIdRef.current = undefined;
          toast.success("Uploaded", { id: toastId });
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
    addFiles(Array.from(e.target.files));
    e.target.value = ""; // so picking the same file again still fires onChange
  };

  const removeFile = (url: string) => {
    URL.revokeObjectURL(url);
    setFiles((prev) => prev.filter((f) => f.url !== url));
  };

  const hasMedia = files.length > 0 || !!sketchBlob || !!audioPreview;
  const [tagPending, setTagPending] = useState(false);
  const canSave = !saving && !uploading && !tagPending && recorderCanSave(rec) &&
    (seal ? !!content.trim() && !hasMedia : !!content.trim() || hasMedia);

  // Keyboard: Esc closes, ⌘/Ctrl+Enter saves. Window-level so it works wherever
  // focus is; the ref keeps the listener from re-binding on every keystroke.
  const saveRef = useRef(handleSave);
  const canSaveRef = useRef(canSave);
  useEffect(() => {
    saveRef.current = handleSave;
    canSaveRef.current = canSave;
  });
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onOpenChange(false);
      } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        if (canSaveRef.current) void saveRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onOpenChange]);

  // Swipe down on the handle/title to dismiss. Direct style writes during the
  // drag (no re-renders); closes past 110px or on a quick flick.
  const sheetRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ y: number; t: number; dy: number } | null>(null);
  const onDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" || window.innerWidth >= 768 || (e.target as Element).closest("button")) return;
    dragRef.current = { y: e.clientY, t: e.timeStamp, dy: 0 };
    e.currentTarget.setPointerCapture(e.pointerId);
    if (sheetRef.current) sheetRef.current.style.transition = "none";
  };
  const onDragMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    // Resist upward drags; follow the finger downward.
    const raw = e.clientY - d.y;
    d.dy = raw < 0 ? raw * 0.2 : raw;
    if (sheetRef.current) sheetRef.current.style.transform = `translateY(${d.dy}px)`;
    if (backdropRef.current) backdropRef.current.style.opacity = String(Math.max(0, 1 - Math.max(0, d.dy) / 400));
  };
  const onDragEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    dragRef.current = null;
    const sheet = sheetRef.current;
    if (!d || !sheet) return;
    const velocity = d.dy / Math.max(1, e.timeStamp - d.t); // px/ms
    const ease = "cubic-bezier(0.32, 0.72, 0, 1)";
    if (d.dy > 110 || (d.dy > 30 && velocity > 0.5)) {
      haptics.tap();
      sheet.style.transition = `transform 0.2s ${ease}`;
      sheet.style.transform = "translateY(100%)";
      if (backdropRef.current) {
        backdropRef.current.style.transition = "opacity 0.2s ease";
        backdropRef.current.style.opacity = "0";
      }
      setTimeout(() => onOpenChange(false), 180);
    } else {
      sheet.style.transition = `transform 0.3s ${ease}, bottom 0.15s ease, max-height 0.15s ease`;
      sheet.style.transform = "";
      if (backdropRef.current) backdropRef.current.style.opacity = "";
    }
  };

  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

  const dropOverlay = dragging && (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-6 pointer-events-none animate-in fade-in-0 duration-150"
      style={{ backgroundColor: "color-mix(in oklab, var(--background) 55%, transparent)", backdropFilter: "blur(10px)", WebkitBackdropFilter: "blur(10px)" }}
    >
      <div
        className="w-full max-w-md aspect-[4/3] rounded-3xl flex flex-col items-center justify-center gap-4 animate-in zoom-in-95 duration-200"
        style={{
          border: "2px dashed color-mix(in oklab, var(--foreground) 35%, transparent)",
          backgroundColor: "color-mix(in oklab, var(--card) 80%, transparent)",
          boxShadow: "0 24px 60px -20px rgba(0,0,0,0.45)",
        }}
      >
        <div
          className="w-16 h-16 rounded-2xl flex items-center justify-center"
          style={{ backgroundColor: "var(--foreground)", animation: "tt-drop-bob 1.4s ease-in-out infinite" }}
        >
          <ImagePlus size={28} style={{ color: "var(--background)" }} />
        </div>
        <div className="text-center space-y-1">
          <p className="text-base font-semibold" style={{ color: "var(--foreground)" }}>
            {open ? "Drop to attach" : "Drop to start a new idea"}
          </p>
          <p className="text-xs" style={{ color: "var(--muted-foreground)" }}>Images and videos</p>
        </div>
      </div>
      <style>{`@keyframes tt-drop-bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-6px)}}`}</style>
    </div>
  );

  if (!open) return <>{dropOverlay}</>;

  return (
    <>
      {dropOverlay}
      {/* Backdrop */}
      <div
        ref={backdropRef}
        className="tt-sheet-backdrop fixed inset-0 z-[55]"
        style={{ backgroundColor: "rgba(0,0,0,0.5)", backdropFilter: "blur(2px)", WebkitBackdropFilter: "blur(2px)" }}
        onClick={() => onOpenChange(false)}
      />

      {/* Sheet — lifts above the iOS keyboard via visualViewport inset.
          Bottom sheet on phones, centred dialog from 768px (see .tt-sheet). */}
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-label="New idea"
        className="tt-sheet fixed left-0 right-0 z-[56] rounded-t-2xl flex flex-col"
        style={{
          backgroundColor: "var(--background)",
          // Never taller than what's visible (keyboard and status bar
          // excluded), so the text box can't end up above the screen.
          maxHeight: visibleHeight
            ? `calc(${visibleHeight}px - max(env(safe-area-inset-top), 12px) - 8px)`
            : "92dvh",
          bottom: keyboardInset,
          borderTop: "1px solid var(--border)",
          transition: "bottom 0.15s ease, max-height 0.15s ease",
        }}
      >
        {/* Drag handle + title: swipe down here to dismiss (touch only) */}
        <div
          className="flex-shrink-0"
          style={{ touchAction: "none" }}
          onPointerDown={onDragStart}
          onPointerMove={onDragMove}
          onPointerUp={onDragEnd}
          onPointerCancel={onDragEnd}
        >
          <div className="tt-sheet-handle flex justify-center pt-3 pb-2">
            <div className="w-9 h-1 rounded-full" style={{ backgroundColor: "color-mix(in oklab, var(--foreground) 22%, transparent)" }} />
          </div>

          <div className="flex items-center justify-between px-4 pb-3 md:pt-4">
            <span className="text-base font-semibold" style={{ color: "var(--foreground)" }}>New Idea</span>
            <div className="flex items-center gap-2">
              <span className="hidden [@media(pointer:fine)]:inline text-[11px]" style={{ color: "var(--muted-foreground)" }}>
                esc
              </span>
              <button
                onClick={() => onOpenChange(false)}
                aria-label="Close"
                className="tt-x tap w-7 h-7 rounded-full flex items-center justify-center"
                style={{ backgroundColor: "var(--muted)" }}
              >
                <X size={14} style={{ color: "var(--muted-foreground)" }} />
              </button>
            </div>
          </div>
        </div>

        {/* Scrollable content */}
        <div className="overflow-y-auto flex-1 px-4 pt-1 pb-6 space-y-4"
          style={{ paddingBottom: "max(24px, env(safe-area-inset-bottom))" }}>
          <PromptCard prompt={prompt} onUse={setPrompt} />
          <div className="relative">
          <textarea
            ref={textareaRef}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder={prompt ? "Start anywhere. A few words is plenty." : "What's on your mind?"}
            autoFocus
            rows={4}
            inputMode="text"
            autoCapitalize="sentences"
            autoCorrect="on"
            spellCheck
            enterKeyHint="enter"
            className="tt-capture-input w-full resize-none rounded-xl p-3.5 text-sm outline-none leading-relaxed md:min-h-[200px] md:text-[15px]"
            style={{
              backgroundColor: "var(--card)",
              color: "var(--foreground)",
              border: "1px solid var(--border)",
            }}
          />
          <SmearCaret textareaRef={textareaRef} />
          </div>

          {/* Attachment tray */}
          {(files.length > 0 || sketchBlob) && (
            <div className="flex gap-2.5 overflow-x-auto pt-1.5 pb-1 -mx-4 px-4 snap-x">
              {files.map((f) => {
                const kind = attachmentKind(f.file);
                const isImage = kind === "image";
                return (
                  <div
                    key={f.url}
                    className="group relative flex-shrink-0 w-24 h-24 snap-start animate-in fade-in-0 zoom-in-90 duration-200"
                  >
                    <div className="w-24 h-24 rounded-2xl overflow-hidden"
                      style={{ backgroundColor: "var(--card)", boxShadow: "0 0 0 1px var(--border), 0 6px 16px -8px rgba(0,0,0,0.35)" }}>
                      {isImage ? (
                        <AttachmentImage src={f.url} name={f.file.name} />
                      ) : kind === "audio" || kind === "file" ? (
                        <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 px-2 text-center"
                          style={{ color: "var(--foreground)" }}>
                          {kind === "audio" ? <Music2 size={22} /> : <FileText size={22} />}
                          <span className="text-[10px] leading-tight line-clamp-2 break-all" style={{ color: "var(--muted-foreground)" }}>
                            {f.file.name}
                          </span>
                        </div>
                      ) : (
                        <>
                          {/* #t= makes iOS paint the first frame instead of a black box */}
                          <video src={`${f.url}#t=0.1`} muted playsInline preload="metadata"
                            className="w-full h-full object-cover" />
                          <div className="absolute bottom-1.5 left-1.5 h-5 px-1.5 rounded-md flex items-center gap-1 text-[10px] font-semibold"
                            style={{ backgroundColor: "rgba(0,0,0,0.6)", color: "#fff" }}>
                            <Video size={10} /> Video
                          </div>
                        </>
                      )}
                    </div>
                    <button
                      onClick={() => removeFile(f.url)}
                      aria-label="Remove attachment"
                      className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full flex items-center justify-center transition-transform active:scale-90"
                      style={{ backgroundColor: "rgba(0,0,0,0.6)", color: "#fff", backdropFilter: "blur(6px)", WebkitBackdropFilter: "blur(6px)" }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                );
              })}
              {sketchBlob && sketchUrl && (
                <div className="relative flex-shrink-0 w-24 h-24 snap-start animate-in fade-in-0 zoom-in-90 duration-200">
                  <img src={sketchUrl} alt="sketch" draggable={false}
                    className="w-24 h-24 rounded-2xl object-cover"
                    style={{ backgroundColor: "#111", boxShadow: "0 0 0 1px var(--border)" }} />
                  <button
                    onClick={clearSketch}
                    aria-label="Remove sketch"
                    className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full flex items-center justify-center transition-transform active:scale-90"
                    style={{ backgroundColor: "rgba(0,0,0,0.6)", color: "#fff" }}
                  >
                    <X size={12} />
                  </button>
                </div>
              )}
              {/* Add-more tile */}
              <button
                onClick={() => fileInputRef.current?.click()}
                aria-label="Add more photos"
                className="flex-shrink-0 w-24 h-24 rounded-2xl flex flex-col items-center justify-center gap-1 snap-start transition-colors active:scale-95"
                style={{ border: "1.5px dashed var(--border)", color: "var(--muted-foreground)" }}
              >
                <Plus size={18} />
                <span className="text-[10px] font-medium">Add</span>
              </button>
            </div>
          )}

          {/* Desktop-only hint; touch devices have no drag source to drop from */}
          {files.length === 0 && !sketchBlob && (
            <p className="hidden [@media(pointer:fine)]:flex items-center gap-1.5 -mt-2 text-[11px]"
              style={{ color: "var(--muted-foreground)" }}>
              <ImagePlus size={12} /> Drag photos, audio or documents here, or paste with ⌘V
            </p>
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

          {/* Tags: pick one, or make a new one without leaving the note. */}
          <TagChips mode="select" value={tagIds} onChange={setTagIds} onPendingChange={setTagPending} />

          {/* Media buttons */}
          <div className="flex gap-2">
            {[
              { label: "Photo", icon: Camera, action: () => fileInputRef.current?.click() },
              { label: "Sketch", icon: Pencil, action: onSketchOpen },
              { label: "Video", icon: Video, action: () => videoInputRef.current?.click() },
              { label: "File", icon: Paperclip, action: () => attachInputRef.current?.click() },
              {
                label: recording ? "Stop" : "Voice",
                icon: recording ? Square : Mic,
                action: handleMicPress,
                active: recording,
              },
              {
                label: seal ? "Sealed" : "Capsule",
                icon: Lock,
                action: () => setSealPicker((v) => !v),
                active: !!seal,
                accent: true,
              },
            ].map(({ label, icon: Icon, action, active, accent }) => (
              <button
                key={label}
                onClick={action}
                className="tt-tool flex-1 flex flex-col items-center gap-1.5 py-3 rounded-xl"
                style={{
                  backgroundColor: active ? (accent ? "color-mix(in oklab, var(--primary) 15%, transparent)" : "rgba(239,68,68,0.15)") : "var(--card)",
                  border: `1px solid ${active ? (accent ? "var(--primary)" : "#ef4444") : "var(--border)"}`,
                }}
              >
                <Icon
                  size={18}
                  style={{ color: active ? (accent ? "var(--primary)" : "#ef4444") : "var(--muted-foreground)" }}
                />
                <span className="text-[10px] font-medium" style={{ color: active ? (accent ? "var(--primary)" : "#ef4444") : "var(--muted-foreground)" }}>
                  {label}
                </span>
              </button>
            ))}
          </div>

          {(sealPicker || seal) && (
            <div className="rounded-xl p-3 space-y-2"
              style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}>
              <p className="text-xs" style={{ color: "var(--muted-foreground)" }}>
                {seal
                  ? <>Sealed until <span style={{ color: "var(--foreground)" }}>{prettyDay(unlockDate(seal))}</span>. You won&apos;t see it anywhere until then; Rewind will hand it back to you.</>
                  : "Seal this note for future you. It stays hidden until the day it opens."}
              </p>
              <div className="flex flex-wrap gap-2">
                {CAPSULE_OPTIONS.map((o) => (
                  <button key={o.months}
                    onClick={() => setSeal(seal === o.months ? null : o.months)}
                    className="px-3 py-1.5 rounded-full text-xs font-medium"
                    style={{
                      backgroundColor: seal === o.months ? "var(--primary)" : "transparent",
                      color: seal === o.months ? "var(--primary-foreground)" : "var(--muted-foreground)",
                      border: `1px solid ${seal === o.months ? "var(--primary)" : "var(--border)"}`,
                    }}>
                    {o.label}
                  </button>
                ))}
                {seal && (
                  <button onClick={() => { setSeal(null); setSealPicker(false); }}
                    className="px-3 py-1.5 rounded-full text-xs" style={{ color: "var(--muted-foreground)" }}>
                    Don&apos;t seal
                  </button>
                )}
              </div>
              {seal && hasMedia && (
                <p className="text-[11px]" style={{ color: "#ef4444" }}>Capsules are text only for now. Remove the attachments to seal it.</p>
              )}
            </div>
          )}

          <input ref={fileInputRef} type="file" accept="image/*,image/heic,image/heif" multiple onChange={handleFileSelect} className="hidden" />
          <input ref={videoInputRef} type="file" accept="video/*" onChange={handleFileSelect} className="hidden" />
          {/* Music, mixes, PDFs, Markdown and other documents */}
          <input ref={attachInputRef} type="file" accept={ATTACH_ACCEPT} multiple onChange={handleFileSelect} className="hidden" />

          {/* Save */}
          <button
            onClick={handleSave}
            disabled={!canSave}
            className="tt-primary w-full py-3.5 rounded-xl text-sm font-semibold"
            style={{
              backgroundColor: canSave ? "var(--foreground)" : "var(--muted)",
              color: canSave ? "var(--background)" : "var(--muted-foreground)",
              transition: "background-color 0.15s ease",
            }}
          >
            {saving || uploading ? "Saving…" : seal ? `Seal until ${prettyDay(unlockDate(seal))}` : "Save Idea"}
            <span className="hidden [@media(pointer:fine)]:inline ml-2 text-[11px] font-medium opacity-50">
              {isMac ? "⌘" : "Ctrl"} ↵
            </span>
          </button>
        </div>
      </div>
    </>
  );
}
