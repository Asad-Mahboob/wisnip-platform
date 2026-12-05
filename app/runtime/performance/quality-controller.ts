export type QualityLevel = "low" | "medium" | "high" | "ultra";
export type QualityMode = "auto" | QualityLevel;
export type VisualQuality = Readonly<{
  level: QualityLevel;
  renderScale: number;
  particleScale: number;
  shadowMapSize: number;
  effects: boolean;
}>;
const levels: QualityLevel[] = ["low", "medium", "high", "ultra"];
const profiles: Record<QualityLevel, VisualQuality> = {
  low: Object.freeze({
    level: "low",
    renderScale: 0.5,
    particleScale: 0.35,
    shadowMapSize: 512,
    effects: false,
  }),
  medium: Object.freeze({
    level: "medium",
    renderScale: 0.75,
    particleScale: 0.65,
    shadowMapSize: 1024,
    effects: true,
  }),
  high: Object.freeze({
    level: "high",
    renderScale: 1,
    particleScale: 1,
    shadowMapSize: 2048,
    effects: true,
  }),
  ultra: Object.freeze({
    level: "ultra",
    renderScale: 1.5,
    particleScale: 1,
    shadowMapSize: 2048,
    effects: true,
  }),
};
export function getQualityProfile(level: QualityLevel): VisualQuality {
  return profiles[level];
}
export class QualityController {
  private initialized = false;
  initializeAuto(level: Exclude<QualityLevel, "ultra">): void {
    if (this.initialized) return;
    this.initialized = true;
    if (this.mode !== "auto" || this.level === level) return;
    this.level = level;
    this.resetWindow();
    this.notify();
  }
  private mode: QualityMode = "auto";
  private level: QualityLevel = "high";
  private start: number | null = null;
  private count = 0;
  private slow = 0;
  private replacements = 0;
  private healthy = 0;
  private lastSample: number | null = null;
  private cooldownUntil = 0;
  private listeners = new Set<() => void>();
  getMode() {
    return this.mode;
  }
  getQuality() {
    return profiles[this.level];
  }
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private notify() {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error) {
        console.error("Quality listener failed", error);
      }
    }
  }
  setMode(mode: QualityMode) {
    if (mode !== "auto" && !levels.includes(mode))
      throw new RangeError("Invalid quality mode");
    if (mode === this.mode) return;
    this.mode = mode;
    this.cooldownUntil = 0;
    if (mode !== "auto") this.level = mode;
    else if (this.level === "ultra") this.level = "high";
    this.resetWindow();
    this.notify();
  }
  resetWindow() {
    this.start = null;
    this.lastSample = null;
    this.count = 0;
    this.slow = 0;
    this.replacements = 0;
    this.healthy = 0;
  }
  observe(
    now: number,
    roundTripMs: number,
    replaced: number,
    fps: number,
    rate: number,
  ) {
    if (
      this.mode !== "auto" ||
      ![now, roundTripMs, replaced, fps, rate].every(Number.isFinite) ||
      fps <= 0 ||
      rate <= 0 ||
      roundTripMs < 0 ||
      replaced < 0
    )
      return;
    const target = fps * rate;
    const budget = 1000 / target;
    if (this.start === null || (this.lastSample !== null &&
        (now < this.lastSample || now - this.lastSample > Math.max(750, 4 * budget)))) {
      this.resetWindow();
      this.start = now;
    }
    if (this.lastSample !== null) this.count++;
    this.lastSample = now;
    if (roundTripMs > budget * 0.9) this.slow++;
    this.replacements += replaced;
    if (now - this.start < 2000 || this.count < 8) return;
    const cadence = 1000 * this.count / (now - this.start) / target;
    const overloaded = cadence < 0.78 || this.slow / this.count > 0.25 || this.replacements / this.count > 0.1;
    const comfortable = cadence >= 0.94 && this.slow === 0 && this.replacements === 0;
    const old = this.level;
    if (now < this.cooldownUntil) {
      this.healthy = 0;
    } else if (overloaded) {
      this.level = levels[Math.max(0, levels.indexOf(this.level) - 1)];
      this.healthy = 0;
    } else if (comfortable) {
      if (++this.healthy >= 4) {
        this.level = levels[Math.min(2, levels.indexOf(this.level) + 1)];
        this.healthy = 0;
      }
    } else this.healthy = 0;
    this.start = now;
    this.count = 0;
    this.slow = 0;
    this.replacements = 0;
    if (old !== this.level) {
      this.cooldownUntil = now + (overloaded ? 2000 : 6000);
      this.notify();
    }
  }
}
