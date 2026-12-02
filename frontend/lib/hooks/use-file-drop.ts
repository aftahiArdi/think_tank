import { useEffect, useRef, useState } from "react";

const HEIC_EXT = /\.(heic|heif)$/i;

/** Images and videos only. HEIC from the Finder/Files app often arrives with an
 * empty MIME type, so fall back to the extension for those. */
export function isAttachable(file: File) {
  return (
    file.type.startsWith("image/") ||
    file.type.startsWith("video/") ||
    (!file.type && HEIC_EXT.test(file.name))
  );
}

/** Give typeless HEIC files a real MIME type, so the upload is sent as
 * image/heic rather than application/octet-stream (which Flask rejects). */
export function normalizeType(file: File) {
  if (file.type || !HEIC_EXT.test(file.name)) return file;
  const type = /\.heif$/i.test(file.name) ? "image/heif" : "image/heic";
  return new File([file], file.name, { type, lastModified: file.lastModified });
}

function carriesFiles(e: DragEvent) {
  return !!e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files");
}

/**
 * Window-wide file drop target. Tracks whether files are being dragged over the
 * page (for the overlay) and hands dropped files to `onDrop`.
 *
 * - dragenter/dragleave fire for every child element, so a depth counter is
 *   used instead of a boolean.
 * - Dragging an <img> that is already on the page also reports "Files" in
 *   Chrome; drags that start inside the document are ignored.
 */
export function useFileDrop(onDrop: (files: File[]) => void, enabled = true) {
  const [dragging, setDragging] = useState(false);
  const onDropRef = useRef(onDrop);
  useEffect(() => {
    onDropRef.current = onDrop;
  });

  useEffect(() => {
    if (!enabled) return;
    let depth = 0;
    let internal = false;

    const reset = () => {
      depth = 0;
      setDragging(false);
    };
    const onDragStart = () => { internal = true; };
    const onDragEnd = () => { internal = false; reset(); };
    const onEnter = (e: DragEvent) => {
      if (internal || !carriesFiles(e)) return;
      e.preventDefault();
      depth += 1;
      setDragging(true);
    };
    const onOver = (e: DragEvent) => {
      if (internal || !carriesFiles(e)) return;
      e.preventDefault(); // required, or the browser opens the file instead
      e.dataTransfer!.dropEffect = "copy";
    };
    const onLeave = (e: DragEvent) => {
      if (internal || !carriesFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const onDropEvt = (e: DragEvent) => {
      if (internal || !carriesFiles(e)) return;
      e.preventDefault();
      reset();
      onDropRef.current(Array.from(e.dataTransfer?.files ?? []));
    };

    window.addEventListener("dragstart", onDragStart);
    window.addEventListener("dragend", onDragEnd);
    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDropEvt);
    return () => {
      window.removeEventListener("dragstart", onDragStart);
      window.removeEventListener("dragend", onDragEnd);
      window.removeEventListener("dragenter", onEnter);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("drop", onDropEvt);
      setDragging(false); // disabled mid-drag: don't leave the overlay stuck on
    };
  }, [enabled]);

  return enabled && dragging;
}
