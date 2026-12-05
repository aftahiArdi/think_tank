import { useState } from "react";
import { uploadFileWithProgress } from "@/lib/api";
import { compressVideo, COMPRESS_OVER } from "@/lib/utils/video";

export function useUpload() {
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0); // 0–1

  const upload = async (ideaId: number, files: File[]) => {
    setUploading(true);
    setUploadProgress(0);
    try {
      const progresses = new Array(files.length).fill(0);

      // Everything is uploaded at full quality, byte for byte (the server makes
      // its own small thumbnails for the feed). The one exception: a video over
      // the 500 MB upload limit is shrunk first, one at a time to spare the
      // phone's memory; that counts as the first half of its progress.
      let queue: Promise<unknown> = Promise.resolve();
      const shrink = (file: File, report: (p: number) => void) => {
        const next = queue.then(() => compressVideo(file, report));
        queue = next;
        return next;
      };

      const results = await Promise.all(
        files.map(async (file, index) => {
          let processedFile = file;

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
