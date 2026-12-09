// Narration timing helpers. Spoken duration is estimated from word count so scenes, narration and
// subtitles stay aligned before the narration audio is synthesised in Studio.
export const WORDS_PER_SECOND = 2.5;

export function spokenSeconds(text: string) {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return words / WORDS_PER_SECOND;
}

/** Scene length: the storyboard's request, extended so narration fits with lead-in and tail. */
export function sceneFrames(requestedSeconds: number, narration: string, fps: number) {
  const needed = narration ? spokenSeconds(narration) + 1.5 : 0;
  const seconds = Math.max(3, Math.min(90, Math.max(requestedSeconds, needed)));
  return Math.round(seconds * fps);
}

/** Splits narration into sentence cues spread across the scene in proportion to their length. */
export function subtitleCues(text: string, sceneFrames: number, fps: number, leadIn = 0.5) {
  const sentences = text.replace(/\s+/g, " ").trim().match(/[^.!?]+[.!?]*["')\]]*/g)?.map((s) => s.trim()).filter(Boolean) ?? [];
  const chunks = sentences.flatMap((sentence) => {
    if (sentence.length <= 90) return [sentence];
    const words = sentence.split(" ");
    const parts: string[] = [];
    let current = "";
    for (const word of words) {
      if ((current + " " + word).trim().length > 80 && current) { parts.push(current); current = word; }
      else current = (current + " " + word).trim();
    }
    if (current) parts.push(current);
    return parts;
  });
  if (!chunks.length) return [];
  const start = Math.round(leadIn * fps);
  const available = Math.max(chunks.length, Math.min(sceneFrames - start, Math.round(spokenSeconds(text) * fps)));
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  let cursor = start;
  return chunks.map((chunk, index) => {
    const length = index === chunks.length - 1 ? Math.max(1, start + available - cursor) : Math.max(1, Math.round(available * chunk.length / total));
    const cue = { text: chunk, startFrame: cursor, durationInFrames: Math.min(length, Math.max(1, sceneFrames - cursor)) };
    cursor += length;
    return cue;
  }).filter((cue) => cue.startFrame < sceneFrames);
}
