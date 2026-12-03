import type { Production } from "../production";
import { getProductionDuration, getSceneStartFrame } from "../production/timing";

export type FrameRange = { start: number; end: number };
export type SubtitleFormat = "srt" | "vtt";

export function exportRange(production: Production, sceneId?: string): FrameRange {
  if (sceneId === undefined) return { start: 0, end: getProductionDuration(production) };
  const index = production.scenes.findIndex((scene) => scene.id === sceneId);
  const start = getSceneStartFrame(production, index);
  return { start, end: start + production.scenes[index].durationInFrames };
}

function timestamp(milliseconds: number, format: SubtitleFormat): string {
  const hours = Math.floor(milliseconds / 3_600_000);
  const minutes = Math.floor(milliseconds / 60_000) % 60;
  const seconds = Math.floor(milliseconds / 1000) % 60;
  const fraction = String(milliseconds % 1000).padStart(3, "0");
  return [hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":") +
    (format === "srt" ? "," : ".") + fraction;
}

export function serializeSubtitles(
  production: Production,
  range: FrameRange,
  language: string,
  format: SubtitleFormat,
): string {
  if (!Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) ||
      range.start < 0 || range.end <= range.start || range.end > getProductionDuration(production))
    throw new RangeError("Select a non-empty frame range within the production.");

  let offset = 0;
  const cues: { start: number; end: number; text: string }[] = [];
  for (const scene of production.scenes) {
    for (const track of scene.subtitles) {
      if (track.language !== language) continue;
      for (const cue of track.cues) {
        const start = Math.max(range.start, offset + cue.startFrame);
        const end = Math.min(range.end, offset + scene.durationInFrames,
          offset + cue.startFrame + cue.durationInFrames);
        if (start < end) cues.push({ start, end, text: cue.text });
      }
    }
    offset += scene.durationInFrames;
  }
  cues.sort((a, b) => a.start - b.start || a.end - b.end);
  const time = (frame: number) =>
    timestamp(Math.round((frame - range.start) * 1000 / production.settings.fps), format);
  let cueNumber = 0;
  const blocks = cues.map(({ start, end, text }) => {
    // A blank payload line terminates a cue in both formats.
    const lines = text.replace(/\r\n?/g, "\n").split("\n").filter((line) => line.trim());
    const payload = lines.join("\n").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    if (!payload) return "";
    const identifier = format === "srt" ? String(++cueNumber) + "\n" : "";
    return identifier + time(start) + " --> " + time(end) + "\n" + payload + "\n\n";
  });
  return (format === "vtt" ? "WEBVTT\n\n" : "") + blocks.join("");
}
