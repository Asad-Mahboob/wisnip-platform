// Narration timing helpers. Before narration audio is prepared in Studio, spoken duration is
// estimated from words and punctuation; once prepared, the measured duration replaces it (see
// narration-timing.ts). Scene length follows the narration and the storyboard, never a fixed range.
export const WORDS_PER_SECOND = 2.5;

/** Natural speech estimate: words at ~2.5/s plus short pauses at sentence and clause boundaries. */
export function spokenSeconds(text: string, speed = 1) {
  const clean = text.trim();
  if (!clean) return 0;
  const words = clean.split(/\s+/).filter(Boolean).length;
  const sentences = (clean.match(/[.!?](\s|$)/g) ?? []).length;
  const clauses = (clean.match(/[,;:—–](\s|$)/g) ?? []).length;
  return (words / WORDS_PER_SECOND + Math.max(0, sentences - 1) * 0.35 + clauses * 0.15) / Math.max(0.25, speed);
}

export const TIMING = { openingSeconds: 1, leadSeconds: 0.3, tailSeconds: 0.6, maxTailSeconds: 1.5 } as const;

/** Scene length: the storyboard's request, extended so narration fits with its lead-in and a short tail. */
export function sceneFrames(requestedSeconds: number, narration: string, fps: number, leadSeconds: number = TIMING.leadSeconds) {
  const needed = narration ? leadSeconds + spokenSeconds(narration) + TIMING.tailSeconds : 0;
  const seconds = Math.max(1, Math.max(narration ? 0 : requestedSeconds, needed, Math.min(requestedSeconds, needed + TIMING.maxTailSeconds)));
  return Math.round(seconds * fps);
}

/** Splits narration into readable cues (≤ ~84 characters) spread across the spoken span in proportion to their length. */
export function subtitleCues(text: string, sceneFrames: number, fps: number, leadIn: number = TIMING.leadSeconds, spokenFrames?: number) {
  const sentences = text.replace(/\s+/g, " ").trim().match(/[^.!?]+[.!?]*["')\]]*/g)?.map((s) => s.trim()).filter(Boolean) ?? [];
  const chunks = sentences.flatMap((sentence) => {
    if (sentence.length <= 84) return [sentence];
    const words = sentence.split(" ");
    const parts: string[] = [];
    let current = "";
    for (const word of words) {
      if ((current + " " + word).trim().length > 78 && current) { parts.push(current); current = word; }
      else current = (current + " " + word).trim();
    }
    if (current) parts.push(current);
    return parts;
  });
  if (!chunks.length) return [];
  const start = Math.round(leadIn * fps);
  const available = Math.max(chunks.length, Math.min(sceneFrames - start, spokenFrames ?? Math.round(spokenSeconds(text) * fps)));
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  let cursor = start;
  return chunks.map((chunk, index) => {
    const length = index === chunks.length - 1 ? Math.max(1, start + available - cursor) : Math.max(1, Math.round(available * chunk.length / total));
    const cue = { text: chunk, startFrame: cursor, durationInFrames: Math.min(length, Math.max(1, sceneFrames - cursor)) };
    cursor += length;
    return cue;
  }).filter((cue) => cue.startFrame < sceneFrames);
}
