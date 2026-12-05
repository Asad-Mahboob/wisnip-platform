import type { ClockSnapshot } from "../clock";

import type { AudioMixer } from "./mixer";

import type { ScheduledAudio } from "./timeline";


type ScheduledNode = {
  source: AudioBufferSourceNode;
  gain: GainNode;
  panner: StereoPannerNode;
};

export type AudioSchedulerMetrics = {
  activeNodes: number;
  scheduledNodes: number;
  missingBuffers: number;
  resynchronizations: number;
  driftMs: number;
  playing: boolean;
};

export class AudioScheduler {
  private readonly mixer: AudioMixer<BaseAudioContext>;

  private readonly timeline: ScheduledAudio[];
  private readonly latestEnd: Float64Array;
  private readonly leafCount: number;

  private readonly buffers = new Map<string, AudioBuffer>();

  private readonly nodes = new Map<string, ScheduledNode>();
  private readonly finished = new Map<string, number>();

  private readonly fps: number;

  private readonly lookAhead = 0.25;

  private readonly driftTolerance = 0.05;

  private anchorAudioTime = 0;
  private anchorProductionTime = 0;

  private playbackRate = 1;

  private playing = false;
  private disposed = false;

  private scheduledNodes = 0;
  private missingBuffers = 0;
  private resynchronizations = 0;

  private driftMs = 0;

  constructor(mixer: AudioMixer<BaseAudioContext>, timeline: ScheduledAudio[], fps: number) {
    this.mixer = mixer;
    this.timeline = timeline;
    this.leafCount = 2 ** Math.ceil(Math.log2(Math.max(1, timeline.length)));
    this.latestEnd = new Float64Array(this.leafCount * 2);
    timeline.forEach((item, index) => { this.latestEnd[this.leafCount + index] = item.endTime; });
    for (let node = this.leafCount - 1; node > 0; node--) {
      this.latestEnd[node] = Math.max(this.latestEnd[2 * node], this.latestEnd[2 * node + 1]);
    }
    this.fps = fps;
  }

  setBuffer(id: string, buffer: AudioBuffer): void {
    if (this.disposed) return;

    this.buffers.set(id, buffer);
  }

  setBuffers(buffers: Map<string, AudioBuffer>): void {
    if (this.disposed) return;

    for (const [id, buffer] of buffers) {
      this.buffers.set(id, buffer);
    }
  }

  retainBuffers(ids: ReadonlySet<string>): void {
    for (const id of this.buffers.keys()) {
      if (!ids.has(id)) this.buffers.delete(id);
    }
  }

  getUpcoming(from: number, to: number): ScheduledAudio[] {
    const result: ScheduledAudio[] = [];
    // Each branch stores its latest end, so a long soundtrack cannot force
    // a scan through every intervening clip.
    const collect = (node: number, start: number, width: number) => {
      const first = this.timeline[start];
      if (!first || first.startTime >= to || this.latestEnd[node] <= from) return;
      if (width === 1) {
        result.push(first);
        return;
      }
      const half = width / 2;
      collect(node * 2, start, half);
      collect(node * 2 + 1, start + half, half);
    };
    collect(1, 0, this.leafCount);
    return result;
  }

  private get context(): BaseAudioContext {
    return this.mixer.context;
  }

  scheduleOffline(): void {
    if (this.disposed || this.context.currentTime !== 0 || this.nodes.size)
      throw new Error("Offline scheduling requires a new audio context.");
    for (const entry of this.timeline) this.schedule(entry, 0);
  }

  private expectedProductionTime(): number {
    return (
      this.anchorProductionTime +
      (this.context.currentTime - this.anchorAudioTime) * this.playbackRate
    );
  }

  private envelopeAt(entry: ScheduledAudio, elapsed: number): number {
    const element = entry.element;

    const fadeIn = element.fadeInFrames / this.fps;

    const fadeOut = element.fadeOutFrames / this.fps;

    const inGain = fadeIn > 0 ? Math.min(1, elapsed / fadeIn) : 1;

    const outGain =
      fadeOut > 0 ? Math.min(1, (entry.duration - elapsed) / fadeOut) : 1;

    return element.volume * Math.max(0, Math.min(inGain, outGain));
  }

  private schedule(entry: ScheduledAudio, productionTime: number): void {
    if (this.nodes.has(entry.id) || this.finished.has(entry.id)) {
      return;
    }

    const buffer = this.buffers.get(entry.id);

    if (!buffer) {
      this.missingBuffers++;
      return;
    }

    const element = entry.element;

    const elapsed = Math.max(0, productionTime - entry.startTime);

    const remaining = entry.duration - elapsed;

    if (remaining <= 0) return;

    let offset = element.offsetInSeconds + elapsed;

    if (element.loop) {
      offset %= buffer.duration;
    } else if (offset >= buffer.duration) {
      return;
    }

    const now = this.context.currentTime;

    const startAt =
      now + Math.max(0, entry.startTime - productionTime) / this.playbackRate;

    const stopAt = startAt + remaining / this.playbackRate;

    const source = this.context.createBufferSource();

    const gain = this.context.createGain();

    const panner = this.context.createStereoPanner();

    source.buffer = buffer;
    source.loop = element.loop;

    source.playbackRate.value = this.playbackRate;

    panner.pan.value = element.pan;

    source.connect(gain);
    gain.connect(panner);

    panner.connect(this.mixer.getInput(element.category));

    gain.gain.setValueAtTime(this.envelopeAt(entry, elapsed), startAt);

    const fadeIn = element.fadeInFrames / this.fps;

    const fadeOut = element.fadeOutFrames / this.fps;

    const fadeOutStart = entry.duration - fadeOut;

    const breakpoints = [fadeIn, fadeOutStart, entry.duration]
      .filter((point) => point > elapsed && point <= entry.duration)
      .sort((a, b) => a - b);

    for (const point of breakpoints) {
      gain.gain.linearRampToValueAtTime(
        this.envelopeAt(entry, point),
        startAt + (point - elapsed) / this.playbackRate,
      );
    }

    const node: ScheduledNode = {
      source,
      gain,
      panner,
    };

    this.nodes.set(entry.id, node);

    source.onended = () => {
      if (this.nodes.get(entry.id) === node) {
        this.nodes.delete(entry.id);
        this.finished.set(entry.id, entry.endTime);
      }

      source.disconnect();
      gain.disconnect();
      panner.disconnect();
    };

    try {
      source.start(startAt, offset);
      source.stop(stopAt);

      this.scheduledNodes++;
    } catch (error) {
      this.nodes.delete(entry.id);

      source.onended = null;

      source.disconnect();
      gain.disconnect();
      panner.disconnect();

      throw error;
    }
  }

  private stopAll(): void {
    for (const node of this.nodes.values()) {
      node.source.onended = null;

      try {
        node.source.stop();
      } catch {
        // Source may already have ended.
      }

      node.source.disconnect();
      node.gain.disconnect();
      node.panner.disconnect();
    }

    this.nodes.clear();
    this.finished.clear();
  }

  private synchronize(snapshot: ClockSnapshot): void {
    this.stopAll();

    this.anchorAudioTime = this.context.currentTime;

    this.anchorProductionTime = snapshot.time;

    this.playbackRate = snapshot.playbackRate;

    this.playing = true;

    this.driftMs = 0;
    this.resynchronizations++;
  }

  update(snapshot: ClockSnapshot): void {
    if (this.disposed) return;

    if (snapshot.status !== "playing" || this.context.state !== "running") {
      if (this.playing) {
        this.stopAll();
      }

      this.playing = false;
      this.driftMs = 0;

      return;
    }

    const drift = this.playing
      ? snapshot.time - this.expectedProductionTime()
      : 0;

    this.driftMs = drift * 1000;

    const needsSync =
      !this.playing ||
      snapshot.playbackRate !== this.playbackRate ||
      Math.abs(drift) > this.driftTolerance;

    if (needsSync) {
      this.synchronize(snapshot);
    }

    const time = this.expectedProductionTime();
    for (const [id, endTime] of this.finished) {
      if (endTime <= time) this.finished.delete(id);
    }

    const upcoming = this.getUpcoming(
      time,
      time + this.lookAhead * this.playbackRate,
    );

    for (const entry of upcoming) {
      this.schedule(entry, time);
    }
  }

  reset(): void {
    if (this.disposed) return;

    this.stopAll();

    this.playing = false;
    this.driftMs = 0;
  }

  getMetrics(): AudioSchedulerMetrics {
    return {
      activeNodes: this.nodes.size,

      scheduledNodes: this.scheduledNodes,

      missingBuffers: this.missingBuffers,

      resynchronizations: this.resynchronizations,

      driftMs: this.driftMs,

      playing: this.playing,
    };
  }

  dispose(): void {
    if (this.disposed) return;

    this.reset();

    this.disposed = true;

    this.buffers.clear();
  }
}
