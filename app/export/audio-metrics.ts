// Objective audio diagnostics on rendered PCM (48 kHz interleaved stereo float). These are technical
// measurements (levels, clipping, silence, timing against the timeline, bus balance); they are not a
// perceptual judgement of voice quality, pronunciation, emotion or musicality, and are labelled so.
// Pure and deterministic.
import type { Production } from "../production";

export const SAMPLE_RATE = 48_000;
const db = (value: number) => (value > 0 ? 20 * Math.log10(value) : -Infinity);
const round = (value: number, digits = 1) => (Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : value);

export type LevelStats = { peakDb: number; rmsDb: number; clippedSamples: number; dcOffset: number };

export function levels(pcm: Float32Array, from = 0, to = pcm.length): LevelStats {
  let peak = 0, sum = 0, clipped = 0, dc = 0;
  const end = Math.min(pcm.length, to);
  for (let i = Math.max(0, from); i < end; i++) {
    const x = pcm[i], a = Math.abs(x);
    if (a > peak) peak = a;
    if (a >= 0.999) clipped++;
    sum += x * x; dc += x;
  }
  const n = Math.max(1, end - Math.max(0, from));
  return { peakDb: round(db(peak)), rmsDb: round(db(Math.sqrt(sum / n))), clippedSamples: clipped, dcOffset: round(dc / n, 4) };
}

/** RMS per window (seconds) over interleaved stereo. */
export function envelope(pcm: Float32Array, windowSeconds = 0.05): Float32Array {
  const frame = Math.max(1, Math.round(windowSeconds * SAMPLE_RATE)) * 2;
  const out = new Float32Array(Math.ceil(pcm.length / frame));
  for (let w = 0; w < out.length; w++) {
    let sum = 0; const start = w * frame, end = Math.min(pcm.length, start + frame);
    for (let i = start; i < end; i++) sum += pcm[i] * pcm[i];
    out[w] = Math.sqrt(sum / Math.max(1, end - start));
  }
  return out;
}

/** Silent stretches (below thresholdDb for at least minSeconds), in seconds relative to the PCM start. */
export function silences(env: Float32Array, windowSeconds = 0.05, thresholdDb = -50, minSeconds = 0.4) {
  const limit = 10 ** (thresholdDb / 20);
  const out: { start: number; end: number }[] = [];
  let begin = -1;
  for (let i = 0; i <= env.length; i++) {
    const quiet = i < env.length && env[i] < limit;
    if (quiet && begin < 0) begin = i;
    if (!quiet && begin >= 0) {
      if ((i - begin) * windowSeconds >= minSeconds) out.push({ start: round(begin * windowSeconds, 2), end: round(i * windowSeconds, 2) });
      begin = -1;
    }
  }
  return out;
}

/** First and last time (seconds) the envelope exceeds thresholdDb inside [from, to). */
export function soundSpan(env: Float32Array, from: number, to: number, windowSeconds = 0.05, thresholdDb = -45) {
  const limit = 10 ** (thresholdDb / 20);
  const a = Math.max(0, Math.floor(from / windowSeconds)), b = Math.min(env.length, Math.ceil(to / windowSeconds));
  let first = -1, last = -1;
  for (let i = a; i < b; i++) if (env[i] >= limit) { if (first < 0) first = i; last = i; }
  return first < 0 ? null : { start: round(first * windowSeconds, 2), end: round((last + 1) * windowSeconds, 2) };
}

/** Sample-to-sample jumps large enough to be audible clicks (abrupt cuts), with their times. */
export function discontinuities(pcm: Float32Array, threshold = 0.5, limit = 20) {
  const out: number[] = [];
  for (let i = 2; i < pcm.length && out.length < limit; i += 1) {
    if (Math.abs(pcm[i] - pcm[i - 2]) > threshold) { out.push(round(Math.floor(i / 2) / SAMPLE_RATE, 3)); i += SAMPLE_RATE / 10; }
  }
  return out;
}

type Clip = { id: string; sceneId: string; category: string; start: number; end: number; text?: string };

/** Timeline clips with global start/end seconds (enabled, not interaction-only). */
export function timelineClips(production: Production): Clip[] {
  const fps = production.settings.fps;
  let offset = 0;
  const clips: Clip[] = [];
  for (const scene of production.scenes) {
    for (const audio of scene.audio) {
      if (!audio.enabled || (audio.properties as { interactionOnly?: boolean } | undefined)?.interactionOnly) continue;
      clips.push({ id: audio.id, sceneId: scene.id, category: audio.category, start: (offset + audio.startFrame) / fps,
        end: (offset + audio.startFrame + audio.durationInFrames) / fps,
        ...(audio.source.type === "narration" ? { text: audio.source.text.slice(0, 80) } : {}) });
    }
    offset += scene.durationInFrames;
  }
  return clips;
}

/** Subtitle cues with global seconds. */
export function timelineCues(production: Production) {
  const fps = production.settings.fps;
  let offset = 0;
  const cues: { sceneId: string; start: number; end: number; text: string }[] = [];
  for (const scene of production.scenes) {
    for (const track of scene.subtitles) for (const cue of track.cues)
      cues.push({ sceneId: scene.id, start: (offset + cue.startFrame) / fps, end: (offset + cue.startFrame + cue.durationInFrames) / fps, text: cue.text });
    offset += scene.durationInFrames;
  }
  return cues;
}

/**
 * The diagnostic report. `mix` is the full timeline mix; `narration` and `background` are the same range
 * rendered with only narration clips and with everything else (for bus balance). All times are global
 * seconds; `start` is where the PCM begins.
 */
export function audioReport(production: Production, start: number, mix: Float32Array, narration?: Float32Array, background?: Float32Array) {
  const window = 0.05;
  const env = envelope(mix, window);
  const duration = mix.length / 2 / SAMPLE_RATE;
  const clips = timelineClips(production).filter((c) => c.end > start && c.start < start + duration);
  const cues = timelineCues(production);
  const findings: string[] = [];
  const overall = levels(mix);
  if (overall.clippedSamples > 0) findings.push(`${overall.clippedSamples} clipped sample(s) (|x| ≥ 0.999): reduce gain on the loudest clips.`);
  if (overall.peakDb > -1 && overall.clippedSamples === 0) findings.push(`Peak ${overall.peakDb} dBFS leaves under 1 dB of headroom.`);
  if (overall.rmsDb < -40) findings.push(`Overall level is very low (${overall.rmsDb} dBFS RMS).`);
  const quiet = silences(env, window).map((s) => ({ start: round(s.start + start, 2), end: round(s.end + start, 2) }));
  const narrEnv = narration ? envelope(narration, window) : null;
  const narrationClips = clips.filter((c) => c.category === "narration").map((clip) => {
    const span = soundSpan(narrEnv ?? env, clip.start - start, clip.end - start, window);
    const local = span ? { start: round(span.start + start, 2), end: round(span.end + start, 2) } : null;
    const overlapping = cues.filter((cue) => cue.end > clip.start && cue.start < clip.end);
    const cueStart = overlapping.length ? Math.min(...overlapping.map((c) => c.start)) : null;
    const cueEnd = overlapping.length ? Math.max(...overlapping.map((c) => c.end)) : null;
    const tail = local ? round(clip.end - local.end, 2) : null;
    const result = {
      id: clip.id, sceneId: clip.sceneId, text: clip.text, clip: { start: round(clip.start, 2), end: round(clip.end, 2) }, speech: local,
      onsetDelay: local ? round(local.start - clip.start, 2) : null,
      cutOff: local ? clip.end - local.end < window * 1.5 && (narrEnv ?? env)[Math.min((narrEnv ?? env).length - 1, Math.floor((clip.end - start) / window) - 1)] > 10 ** (-30 / 20) : false,
      subtitles: cueStart === null ? null : { start: round(cueStart, 2), end: round(cueEnd!, 2),
        startOffset: local ? round(cueStart - local.start, 2) : null, endOffset: local ? round(cueEnd! - local.end, 2) : null },
      balanceDb: null as number | null,
    };
    if (!local) findings.push(`Narration ${clip.id} (${clip.sceneId}) is silent in its clip window: not prepared, missing resource or muted.`);
    if (result.cutOff) findings.push(`Narration ${clip.id} is still speaking when its clip ends at ${round(clip.end, 2)} s: it is cut off.`);
    if (tail !== null && tail > 1.5) findings.push(`Narration ${clip.id} ends ${tail} s before its clip: the clip (or scene pacing) is longer than the speech.`);
    if (result.subtitles?.startOffset != null && Math.abs(result.subtitles.startOffset) > 0.4)
      findings.push(`Subtitles for ${clip.id} start ${result.subtitles.startOffset > 0 ? "late" : "early"} by ${Math.abs(result.subtitles.startOffset)} s relative to the speech.`);
    if (result.subtitles?.endOffset != null && result.subtitles.endOffset < -0.5)
      findings.push(`Subtitles for ${clip.id} disappear ${Math.abs(result.subtitles.endOffset)} s before the speech ends.`);
    if (!overlapping.length && cues.length) findings.push(`Narration ${clip.id} has no overlapping subtitle cue.`);
    if (narration && background && local) {
      const from = Math.round((local.start - start) * SAMPLE_RATE) * 2, to = Math.round((local.end - start) * SAMPLE_RATE) * 2;
      const n = levels(narration, from, to).rmsDb, b = levels(background, from, to).rmsDb;
      if (Number.isFinite(n) && Number.isFinite(b)) {
        result.balanceDb = round(n - b);
        if (n - b < 6) findings.push(`During ${clip.id} the background is only ${round(n - b)} dB below the narration: speech may be masked (aim for ≥ 10 dB).`);
      }
    }
    return result;
  });
  const clicks = discontinuities(mix).map((t) => round(t + start, 3));
  if (clicks.length) findings.push(`${clicks.length} abrupt waveform jump(s) (possible clicks or hard cuts) at ${clicks.slice(0, 5).join(", ")} s.`);
  return {
    kind: "technical" as const,
    note: "Objective measurements of the rendered mix. They do not judge voice quality, pronunciation, emotion or musical fit.",
    range: { start: round(start, 2), duration: round(duration, 2) },
    levels: overall,
    narrationBus: narration ? levels(narration) : null,
    backgroundBus: background ? levels(background) : null,
    silences: quiet.slice(0, 20),
    narration: narrationClips,
    clicks: clicks.slice(0, 10),
    findings,
  };
}
