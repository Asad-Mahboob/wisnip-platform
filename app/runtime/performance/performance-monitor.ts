import { FrameMonitor } from './frame-monitor';
import { AudioMonitor } from './audio-monitor';
import { ResourceMonitor } from './resource-monitor';

const entryWindows = [500, 1000, 2000, 5000] as const;
type SceneEntry = {
  sceneId: string;
  name: string;
  requestedAt: number;
  startFrame: number;
  endFrame: number;
  firstAckMs: number | null;
  /** Time until the incoming scene replaced the outgoing one on screen (atomic handover). */
  presentedMs: number | null;
  handoverWaitMs: number | null;
  counts: number[];
};

export class PerformanceMonitor {
  readonly frames: FrameMonitor;
  readonly audio = new AudioMonitor();
  readonly resources = new ResourceMonitor();
  visualStartup: {
    sandboxReadyMs: number | null;
    assetsReadyMs: number | null;
    firstRenderedMs: number | null;
    firstAnimatedMs: number | null;
  } | null = null;
  private sceneEntries: SceneEntry[] = [];

  enterScene(sceneId: string, name: string, startFrame: number, endFrame: number, now?: number): void {
    if (this.sceneEntries.at(-1)?.sceneId === sceneId) return;
    this.sceneEntries.push({ sceneId, name, startFrame, endFrame, requestedAt: now ?? performance.now(), firstAckMs: null, presentedMs: null, handoverWaitMs: null, counts: [0, 0, 0, 0] });
    if (this.sceneEntries.length > 64) this.sceneEntries.shift();
  }

  /** The sandbox revealed the incoming scene after waiting `waitedMs` for its first presentable frame. */
  presentScene(now: number, waitedMs: number): void {
    const entry = this.sceneEntries.at(-1);
    if (!entry || entry.presentedMs !== null) return;
    entry.presentedMs = now - entry.requestedAt;
    entry.handoverWaitMs = waitedMs;
  }

  /** Counts a frame acknowledged while its scene is visible (not hidden behind an outgoing scene). */
  acknowledgeScene(frame: number, now: number, playing: boolean, visible = true): void {
    const entry = this.sceneEntries.at(-1);
    if (!entry || !visible || frame < entry.startFrame || frame >= entry.endFrame) return;
    const elapsed = now - entry.requestedAt;
    entry.firstAckMs ??= elapsed;
    if (!playing || elapsed > entryWindows[entryWindows.length - 1]) return;
    for (let index = 0; index < entryWindows.length; index++) {
      if (elapsed <= entryWindows[index]) entry.counts[index]++;
    }
  }
  constructor(capacity = 240) { this.frames = new FrameMonitor(capacity); }
  snapshot() { return { frames: this.frames.snapshot(), audio: this.audio.snapshot(), resources: this.resources.snapshot(),
    visualStartup: this.visualStartup && { ...this.visualStartup },
    sceneEntries: this.sceneEntries.map(({sceneId, name, firstAckMs, presentedMs, handoverWaitMs, counts}) => ({
      sceneId, name, firstAckMs, presentedMs, handoverWaitMs, windows: entryWindows.map((durationMs, index) => ({
        durationMs, acknowledgedFrames: counts[index],
      })),
    })) }; }
  reset(): void { this.frames.reset(); this.audio.reset(); this.resources.reset(); this.visualStartup = null; this.sceneEntries = []; }
}
