import { useState } from "react";
import { uploadFileWithProgress } from "@/lib/api";
import { compressVideo, COMPRESS_OVER } from "@/lib/utils/video";

const COMPRESSION_OPTIONS = {
  maxWidthOrHeight: 1920,
  useWebWorker: true,
  initialQuality: 0.8,
};

export function useUpload() {
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0); // 0–1

  const upload = async (ideaId: number, files: File[]) => {
    setUploading(true);
    setUploadProgress(0);
    try {
      const progresses = new Array(files.length).fill(0);

      // Big videos are shrunk first, one at a time to spare the phone's memory.
      // That counts as the first half of their progress.
      let queue: Promise<unknown> = Promise.resolve();
      const shrink = (file: File, report: (p: number) => void) => {
        const next = queue.then(() => compressVideo(file, report));
        queue = next;
        return next;
      };

      const results = await Promise.all(
        files.map(async (file, index) => {
          let processedFile = file;

          // Compress images client-side before upload (skip HEIC/HEIF — canvas can't decode them)
          // (incl. heic-sequence/heif-sequence). The server converts HEIC to JPEG.
          const compressible = file.type.startsWith("image/") &&
            !/hei[cf]/i.test(file.type) && !/\.hei[cf]$/i.test(file.name);
          if (compressible) {
            try {
              // Loaded on first upload instead of shipping in the app's startup bundle.
              const { default: imageCompression } = await import("browser-image-compression");
              const compressed = await imageCompression(file, COMPRESSION_OPTIONS);
              processedFile = new File([compressed], file.name, { type: compressed.type || file.type });
            } catch {
              // Browser couldn't decode it: send the original rather than fail the upload.
            }
          }

          const report = (p: number) => {
            progresses[index] = p;
            setUploadProgress(progresses.reduce((a, b) => a + b, 0) / progresses.length);
          };
          const bigVideo = file.type.startsWith("video/") && file.size > COMPRESS_OVER;
          if (bigVideo) processedFile = await shrink(file, (p) => report(p / 2));

          return uploadFileWithProgress(ideaId, processedFile, (p) => report(bigVideo ? 0.5 + p / 2 : p));
        })
      );

      setUploadProgress(1);
      return results;
    } finally {
      setUploading(false);
    }
  };

  return { upload, uploading, uploadProgress };
}
