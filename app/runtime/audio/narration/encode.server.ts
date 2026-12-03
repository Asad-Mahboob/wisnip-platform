import { execFile } from "node:child_process";

export async function encodePreparedNarration(wav: Buffer, executable: string, signal?: AbortSignal) {
  const sampleRate = wav.length >= 44 ? wav.readUInt32LE(24) : 0;
  if (wav.length < 46 || wav.toString("ascii", 0, 4) !== "RIFF" ||
    wav.toString("ascii", 8, 16) !== "WAVEfmt " || wav.readUInt32LE(16) !== 16 ||
    wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 || wav.readUInt16LE(34) !== 16 ||
    wav.toString("ascii", 36, 40) !== "data" || wav.readUInt32LE(40) !== wav.length - 44 ||
    sampleRate < 8000 || sampleRate > 48000 || (wav.length - 44) % 2)
    throw new Error("Expected a mono PCM WAV from the narration generator.");
  const duration = (wav.length - 44) / (sampleRate * 2);
  if (duration > 300) throw new Error("Prepare narration in clips of five minutes or less.");

  const compressed = await new Promise<Buffer>((resolve, reject) => {
    const child = execFile(executable, [
      "-hide_banner", "-loglevel", "error", "-f", "wav", "-i", "pipe:0",
      "-c:a", "libopus", "-b:a", "64k", "-application", "voip", "-f", "ogg", "pipe:1",
    ], { encoding: "buffer", maxBuffer: 5_000_000, timeout: 45_000, signal, windowsHide: true },
    (error, stdout) => {
      if (!error) resolve(stdout);
      else if (error.code === "ENOENT")
        reject(new Error("FFmpeg was not found. Set WISNIP_EXPORT_FFMPEG to its executable path and restart Studio."));
      else reject(new Error("Unable to encode Opus narration. Check that FFmpeg supports libopus."));
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(wav);
  });
  return { compressed, duration };
}
