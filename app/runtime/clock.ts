export type ClockStatus = "paused" | "playing" | "ended";

export type ClockSnapshot = Readonly<{
  status: ClockStatus;

  frame: number;
  time: number;

  fps: number;

  durationInFrames: number;
  durationInSeconds: number;

  playbackRate: number;
  progress: number;
}>;

export type ClockListener = (snapshot: ClockSnapshot) => void;

export type ClockDriver = {
  now(): number;

  request(callback: (timestamp: number) => void): number;

  cancel(handle: number): void;
};

const browserDriver: ClockDriver = {
  now: () => performance.now(),

  request: (callback) => requestAnimationFrame(callback),

  cancel: (handle) => cancelAnimationFrame(handle),
};

export class MasterClock {
  private readonly fps: number;

  private readonly durationInFrames: number;

  private readonly durationInSeconds: number;

  private readonly driver: ClockDriver;

  private status: ClockStatus = "paused";

  private position = 0;

  private playbackRate = 1;

  private anchorTime = 0;

  private anchorPosition = 0;

  private animationHandle: number | null = null;

  private listeners = new Set<ClockListener>();

  private disposed = false;

  private playbackGuard: (() => boolean) | null = null;

  // Interactive Timeline: playback stops exactly at this time (an incomplete checkpoint) and reports it.
  private barrier: number | null = null;

  private onBarrier: (() => void) | null = null;

  constructor(
    fps: number,
    durationInFrames: number,
    driver: ClockDriver = browserDriver,
  ) {
    if (!Number.isInteger(fps) || fps <= 0) {
      throw new RangeError("Invalid FPS.");
    }

    if (!Number.isSafeInteger(durationInFrames) || durationInFrames <= 0) {
      throw new RangeError("Invalid duration.");
    }

    this.fps = fps;

    this.durationInFrames = durationInFrames;

    this.durationInSeconds = durationInFrames / fps;

    this.driver = driver;
  }

  private assertActive(): void {
    if (this.disposed) {
      throw new Error("Clock has been disposed.");
    }
  }

  setPlaybackGuard(guard: () => boolean): void {
    this.assertActive();

    if (this.playbackGuard) {
      throw new Error("Playback guard is already installed.");
    }

    this.playbackGuard = guard;

    if (!guard()) {
      this.pause();
    }
  }

  private clampTime(seconds: number): number {
    return Math.max(0, Math.min(this.durationInSeconds, seconds));
  }

  private sampleTime(now: number): number {
    if (this.status !== "playing") {
      return this.position;
    }

    const elapsed = Math.max(0, (now - this.anchorTime) / 1000);
    const time = this.clampTime(this.anchorPosition + elapsed * this.playbackRate);

    return this.barrier !== null && this.anchorPosition <= this.barrier ? Math.min(time, this.barrier) : time;
  }

  /**
   * Stops playback at `seconds` (when it lies ahead of the position) and calls `onReach` once there.
   * `null` removes the barrier. Used for Interactive Timeline checkpoints.
   */
  setBarrier(seconds: number | null, onReach?: () => void): void {
    this.assertActive();
    if (seconds !== null && !Number.isFinite(seconds)) throw new RangeError("Invalid barrier.");
    if (this.status === "playing") {
      const now = this.driver.now();
      this.position = this.sampleTime(now);
      this.anchorPosition = this.position;
      this.anchorTime = now;
    }
    this.barrier = seconds === null ? null : this.clampTime(seconds);
    this.onBarrier = onReach ?? null;
  }

  getBarrier(): number | null {
    return this.barrier;
  }

  getSnapshot(): ClockSnapshot {
    const time = this.sampleTime(this.driver.now());

    const frame = Math.min(
      this.durationInFrames - 1,
      Math.floor(time * this.fps + 1e-8),
    );

    return Object.freeze({
      status: this.status,

      frame,
      time,

      fps: this.fps,

      durationInFrames: this.durationInFrames,

      durationInSeconds: this.durationInSeconds,

      playbackRate: this.playbackRate,

      progress: time / this.durationInSeconds,
    });
  }

  subscribe(listener: ClockListener): () => void {
    this.assertActive();

    this.listeners.add(listener);

    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snapshot = this.getSnapshot();

    for (const listener of [...this.listeners]) {
      try {
        listener(snapshot);
      } catch (error) {
        console.error("Clock subscriber failed:", error);
      }
    }
  }

  private cancelScheduledFrame(): void {
    if (this.animationHandle !== null) {
      this.driver.cancel(this.animationHandle);

      this.animationHandle = null;
    }
  }

  private schedule(): void {
    if (
      this.disposed ||
      this.status !== "playing" ||
      this.animationHandle !== null
    ) {
      return;
    }

    this.animationHandle = this.driver.request(this.tick);
  }

  private tick = (timestamp: number): void => {
    this.animationHandle = null;

    if (this.disposed || this.status !== "playing") {
      return;
    }

    if (this.playbackGuard && !this.playbackGuard()) {
      this.pause();

      return;
    }

    this.position = this.sampleTime(timestamp);

    if (this.position >= this.durationInSeconds) {
      this.position = this.durationInSeconds;

      this.status = "ended";
    } else if (this.barrier !== null && this.anchorPosition <= this.barrier && this.position >= this.barrier) {
      this.position = this.barrier;
      this.status = "paused";
      this.emit();
      this.onBarrier?.();
      return;
    }

    this.emit();

    this.schedule();
  };

  play(): void {
    this.assertActive();

    if (this.playbackGuard && !this.playbackGuard()) {
      throw new Error("Production is not ready for playback.");
    }

    if (this.status === "playing") {
      return;
    }

    if (this.position >= this.durationInSeconds) {
      this.position = 0;
    }

    this.anchorPosition = this.position;

    this.anchorTime = this.driver.now();

    this.status = "playing";

    this.emit();

    this.schedule();
  }

  pause(): void {
    this.assertActive();

    if (this.status !== "playing") {
      return;
    }

    this.position = this.sampleTime(this.driver.now());

    this.status = this.position >= this.durationInSeconds ? "ended" : "paused";

    this.cancelScheduledFrame();

    this.emit();
  }

  toggle(): void {
    if (this.status === "playing") {
      this.pause();
    } else {
      this.play();
    }
  }

  seek(seconds: number): void {
    this.assertActive();

    if (!Number.isFinite(seconds)) {
      throw new RangeError("Invalid seek time.");
    }

    this.position = this.clampTime(seconds);

    this.anchorPosition = this.position;

    this.anchorTime = this.driver.now();

    if (this.position >= this.durationInSeconds) {
      this.status = "ended";

      this.cancelScheduledFrame();
    } else if (this.status === "ended") {
      this.status = "paused";
    }

    this.emit();

    this.schedule();
  }

  seekFrame(frame: number): void {
    if (!Number.isSafeInteger(frame)) {
      throw new RangeError("Invalid frame.");
    }

    const target = Math.max(0, Math.min(this.durationInFrames - 1, frame));

    this.seek(target / this.fps);
  }

  setPlaybackRate(rate: number): void {
    this.assertActive();

    if (!Number.isFinite(rate) || rate <= 0 || rate > 16) {
      throw new RangeError(
        "Playback rate must be greater than 0 and at most 16.",
      );
    }

    const now = this.driver.now();

    this.position = this.sampleTime(now);

    this.anchorPosition = this.position;

    this.anchorTime = now;

    this.playbackRate = rate;

    if (this.position >= this.durationInSeconds) {
      this.status = "ended";

      this.cancelScheduledFrame();
    }

    this.emit();
  }

  /**
   * Shifts the running clock by a small amount without emitting, so the
   * production can follow an external authoritative clock (the audio
   * hardware clock) without a discontinuity.
   */
  correct(seconds: number): void {
    if (this.disposed || this.status !== "playing" || !Number.isFinite(seconds) || seconds === 0) return;

    const now = this.driver.now();
    const time = this.sampleTime(now);
    const target = this.clampTime(time + seconds);

    this.anchorPosition += target - time;
    this.position = target;
  }

  stop(): void {
    this.assertActive();

    this.cancelScheduledFrame();

    this.position = 0;

    this.anchorPosition = 0;

    this.anchorTime = this.driver.now();

    this.status = "paused";

    this.emit();
  }

  dispose(): void {
    if (this.disposed) return;

    this.position = this.sampleTime(this.driver.now());

    this.cancelScheduledFrame();

    this.listeners.clear();

    this.playbackGuard = null;
    this.barrier = null;
    this.onBarrier = null;

    this.status = "paused";

    this.disposed = true;
  }
}
