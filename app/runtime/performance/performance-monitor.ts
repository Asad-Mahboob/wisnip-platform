import { FrameMonitor } from './frame-monitor';
import { AudioMonitor } from './audio-monitor';
import { ResourceMonitor } from './resource-monitor';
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
  constructor(capacity = 240) { this.frames = new FrameMonitor(capacity); }
  snapshot() { return { frames: this.frames.snapshot(), audio: this.audio.snapshot(), resources: this.resources.snapshot(),
    visualStartup: this.visualStartup && { ...this.visualStartup } }; }
  reset(): void { this.frames.reset(); this.audio.reset(); this.resources.reset(); this.visualStartup = null; }
}
