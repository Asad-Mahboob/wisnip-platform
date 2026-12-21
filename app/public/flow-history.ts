export type FlowRecord = { entry: string; revision: string; seconds: number; completed: boolean; journey?: true; updatedAt?: number };
export const historyBatchSize = 400;
export const discoveryHintLimit = 16_000;

// A completed Flow stays completed, while playback can upgrade an exploration-only record.
export function historyLevel(record: FlowRecord) {
  return record.completed ? 3 : record.seconds > 0 ? 2 : 1;
}

export type PlaybackSample = { time: number; at: number; status: string; watched: number };

export function samplePlayback(previous: PlaybackSample | undefined, time: number, at: number, status: string): PlaybackSample {
  const elapsed = previous ? (at - previous.at) / 1000 : 0;
  const advance = previous ? time - previous.time : 0;
  const continuous = previous?.status === "playing" && elapsed > 0 && elapsed <= 1 &&
    advance > 0 && advance <= elapsed + 0.15;
  return { time, at, status, watched: (previous?.watched ?? 0) + (continuous ? advance : 0) };
}

export function viewingLevel(sample: PlaybackSample, duration: number) {
  if (duration <= 0) return 0;
  if (sample.status === "ended" && sample.watched >= duration * .9) return 3;
  return sample.watched >= Math.min(3, duration * .5) ? 2 : 0;
}
