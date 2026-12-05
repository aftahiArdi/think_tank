// Shrinks big videos on the phone before upload, using the device's own video
// hardware (WebCodecs, via mediabunny). Anything it can't do safely returns the
// original file: a large upload is better than a damaged or missing video.

/** Videos are uploaded untouched at full quality; only one over the server's
 *  500 MB upload limit is shrunk, since it would otherwise be refused. */
export const COMPRESS_OVER = 500 * 1024 * 1024;
const LONG_SIDE = 1920;
const VIDEO_BITRATE = 5_000_000;
/** Keep the result only if it saves at least a quarter. */
const WORTH_IT = 0.75;

export async function compressVideo(file: File, onProgress?: (p: number) => void): Promise<File> {
  if (!file.type.startsWith("video/") || file.size <= COMPRESS_OVER) return file;
  const keep = (why: string) => {
    console.info(`Video not compressed (${why}), sending the original`);
    return file;
  };
  if (typeof VideoEncoder === "undefined") return keep("this browser can't");
  try {
    // Loaded only when a big video is attached.
    const { Input, Output, Conversion, ALL_FORMATS, BlobSource, BufferTarget, Mp4OutputFormat, canEncodeVideo } =
      await import("mediabunny");
    const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    const track = await input.getPrimaryVideoTrack();
    // HDR would come out washed out after re-encoding.
    if (!track || (await track.hasHighDynamicRange())) return keep("HDR or no picture");
    const w = await track.getDisplayWidth(), h = await track.getDisplayHeight();
    const scale = Math.min(1, LONG_SIDE / Math.max(w, h));
    const even = (n: number) => 2 * Math.round((n * scale) / 2);
    const size = { width: even(w), height: even(h) };
    if (!(await canEncodeVideo("avc", { ...size, bitrate: VIDEO_BITRATE }))) return keep("no H.264 encoder");

    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target });
    const conversion = await Conversion.init({
      input,
      output,
      video: { ...size, fit: "contain", codec: "avc", bitrate: VIDEO_BITRATE },
    });
    // Never accept a copy that lost its picture or sound.
    if (!conversion.isValid || conversion.discardedTracks.some((d) => d.track.isVideoTrack() || d.track.isAudioTrack())) {
      return keep(`would lose a track: ${conversion.discardedTracks.map((d) => d.reason).join()}`);
    }
    if (onProgress) conversion.onProgress = onProgress;
    await conversion.execute();
    const data = target.buffer;
    if (!data || data.byteLength > file.size * WORTH_IT) return keep(`only reached ${data?.byteLength} of ${file.size} bytes`);
    return new File([data], file.name.replace(/\.\w+$/, "") + ".mp4", { type: "video/mp4" });
  } catch (e) {
    return keep(String(e));
  }
}
