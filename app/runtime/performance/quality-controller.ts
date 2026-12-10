export type QualityLevel = "low" | "medium" | "high" | "ultra";
export type QualityMode = "auto" | QualityLevel;
/**
 * How much of each authored importance class a quality level can afford
 * (0 = omit, 1 = full detail). Essential scientific content is never reduced;
 * decorative effects are reduced first. Optional: scenes that ignore it are
 * unaffected, and layers opt in with `properties.importance`.
 */
export type QualityImportance = "essential" | "primary" | "decorative";
export type DetailBudget = Readonly<Record<QualityImportance, number>>;
export type VisualQuality = Readonly<{
  level: QualityLevel;
  renderScale: number;
  particleScale: number;
  shadowMapSize: number;
  effects: boolean;
  detail: DetailBudget;
}>;
export type QualityTransition = Readonly<{
  from: QualityLevel;
  to: QualityLevel;
  reason: "overload" | "severe-overload" | "stall" | "recovered" | "manual" | "initial";
  at: number;
}>;
const levels: QualityLevel[] = ["low", "medium", "high", "ultra"];
const profiles: Record<QualityLevel, VisualQuality> = {
  low: Object.freeze({
    level: "low",
    renderScale: 0.5,
    particleScale: 0.35,
    shadowMapSize: 512,
    effects: false,
    detail: Object.freeze({ essential: 1, primary: 0.75, decorative: 0 }),
  }),
  medium: Object.freeze({
    level: "medium",
    renderScale: 0.75,
    particleScale: 0.65,
    shadowMapSize: 1024,
    effects: true,
    detail: Object.freeze({ essential: 1, primary: 1, decorative: 0.5 }),
  }),
  high: Object.freeze({
    level: "high",
    renderScale: 1,
    particleScale: 1,
    shadowMapSize: 2048,
    effects: true,
    detail: Object.freeze({ essential: 1, primary: 1, decorative: 1 }),
  }),
  ultra: Object.freeze({
    level: "ultra",
    renderScale: 1.5,
    particleScale: 1,
    shadowMapSize: 2048,
    effects: true,
    detail: Object.freeze({ essential: 1, primary: 1, decorative: 1 }),
  }),
};
export function getQualityProfile(level: QualityLevel): VisualQuality {
  return profiles[level];
}

const importances: readonly QualityImportance[] = ["essential", "primary", "decorative"];
/** Reads an authored importance value; anything unrecognised counts as primary (never dropped). */
export function readImportance(value: unknown): QualityImportance {
  return importances.includes(value as QualityImportance) ? value as QualityImportance : "primary";
}
/** Detail scale for an importance class at a quality (1 when the quality predates budgets). */
export function detailScale(quality: Pick<VisualQuality, "detail"> | undefined, importance: unknown): number {
  const value = quality?.detail?.[readImportance(importance)];
  return typeof value === "number" && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1;
}

// Evaluation windows. Severe overload is judged on a short window so a
// struggling device drops quality within about a second; ordinary overload
// and recovery use a longer window to avoid reacting to brief hiccups.
const SEVERE_WINDOW_MS = 1000;
const SEVERE_MIN_INTERVALS = 6;
const WINDOW_MS = 2000;
const MIN_INTERVALS = 8;
// An acknowledgement gap this long means rendering (or the main thread)
// stalled. Explicit pauses, seeks, scene changes and visibility changes reset
// the window, so gaps observed here are genuine stalls.
const STALL_GAP_MS = 500;
const SEVERE_STALL_MS = 1500;
const STALL_MEMORY_MS = 4000;
// Recovery hysteresis: four healthy windows (~8 s) to step up, doubled each
// time that level has already failed during this session.
const HEALTHY_WINDOWS = 4;
const MAX_HEALTHY_WINDOWS = 32;
// After a scene change, mounting, first compilation, first uploads and the
// driver's first draws of a new program are one-off costs. They are not
// evidence about the scene's sustained cost, so no reduction is decided on
// them.
export const SCENE_ENTRY_GRACE_MS = 2000;

export class QualityController {
  private initialized = false;
  private mode: QualityMode = "auto";
  private level: QualityLevel = "high";
  private start: number | null = null;
  private count = 0;
  private slow = 0;
  private replacements = 0;
  private healthy = 0;
  private lastSample: number | null = null;
  private cooldownUntil = 0;
  private stalls: number[] = [];
  private readonly failures = new Map<QualityLevel, number>();
  private readonly transitions: QualityTransition[] = [];
  private listeners = new Set<() => void>();
  private reductionHold: string | null = null;
  private graceUntil = 0;

  /** Applies the starting level for automatic quality, once per runtime. */
  initializeAuto(level: Exclude<QualityLevel, "ultra">): void {
    if (this.initialized) return;
    this.initialized = true;
    if (this.mode !== "auto" || this.level === level) return;
    this.change(level, "initial", 0);
    this.resetWindow();
  }
  getMode() {
    return this.mode;
  }
  getQuality() {
    return profiles[this.level];
  }
  /** Recent automatic and manual transitions, newest last (diagnostics). */
  getTransitions(): readonly QualityTransition[] {
    return this.transitions;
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
  private change(level: QualityLevel, reason: QualityTransition["reason"], at: number) {
    if (level === this.level) return false;
    this.transitions.push(Object.freeze({ from: this.level, to: level, reason, at }));
    if (this.transitions.length > 32) this.transitions.shift();
    this.level = level;
    return true;
  }
  setMode(mode: QualityMode) {
    if (mode !== "auto" && !levels.includes(mode))
      throw new RangeError("Invalid quality mode");
    if (mode === this.mode) return;
    this.mode = mode;
    this.cooldownUntil = 0;
    this.initialized = true;
    if (mode !== "auto") this.change(mode, "manual", 0);
    else if (this.level === "ultra") this.change("high", "manual", 0);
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
  /** Starts a new measurement window that ignores the scene's entry costs. */
  enterScene(now: number, graceMs = SCENE_ENTRY_GRACE_MS) {
    this.resetWindow();
    this.graceUntil = now + graceMs;
  }
  private restartWindow(now: number) {
    this.start = now;
    this.count = 0;
    this.slow = 0;
    this.replacements = 0;
  }
  /**
   * Suspends automatic reductions while measurements show the bottleneck is
   * not visual complexity (e.g. GPU and sandbox well within budget while the
   * page cannot schedule frames). Recovery is unaffected. null clears it.
   */
  holdReductions(reason: string | null) {
    this.reductionHold = reason;
  }
  getReductionHold() {
    return this.reductionHold;
  }
  private stepDown(now: number, steps: number, reason: QualityTransition["reason"], cooldown: number) {
    if (this.reductionHold) { this.healthy = 0; return; }
    const index = levels.indexOf(this.level);
    const target = levels[Math.max(0, index - steps)];
    this.healthy = 0;
    this.stalls = [];
    if (!this.change(target, reason, now)) return;
    // Remember that the abandoned level could not sustain its cadence. A
    // stall (a single long gap) has many possible causes, so it does not
    // lengthen recovery to that level for the rest of the session.
    if (reason !== "stall") for (let failed = index; failed > levels.indexOf(target); failed--) {
      const level = levels[failed];
      this.failures.set(level, (this.failures.get(level) ?? 0) + 1);
    }
    this.cooldownUntil = now + cooldown;
    this.notify();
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
    if (this.start === null || this.lastSample === null || now < this.lastSample) {
      this.resetWindow();
      this.start = now;
      this.lastSample = now;
      return;
    }
    const gap = now - this.lastSample;
    this.lastSample = now;
    if (now < this.graceUntil) {
      this.restartWindow(now);
      return;
    }
    if (gap > Math.max(STALL_GAP_MS, 6 * budget)) {
      this.stalls = this.stalls.filter(at => now - at < STALL_MEMORY_MS);
      this.stalls.push(now);
      // A single very long stall, or repeated stalls, call for an immediate
      // reduction even though the cadence window cannot be evaluated.
      if (this.level !== "low" && (gap > SEVERE_STALL_MS || this.stalls.length >= 2)) {
        this.stepDown(now, 1, "stall", 1000);
      }
      // The gap itself is not representative of the steady cadence.
      this.restartWindow(now);
      return;
    }
    this.count++;
    if (roundTripMs > budget * 0.9) this.slow++;
    this.replacements += replaced;
    const elapsed = now - this.start;
    if (elapsed < SEVERE_WINDOW_MS || this.count < SEVERE_MIN_INTERVALS) return;
    const cadence = 1000 * this.count / elapsed / target;
    if (now >= this.cooldownUntil && this.level !== "low" &&
        (cadence < 0.5 || (cadence < 0.6 && this.slow / this.count > 0.8))) {
      this.stepDown(now, cadence < 0.35 ? 2 : 1, "severe-overload", 1000);
      this.restartWindow(now);
      return;
    }
    if (elapsed < WINDOW_MS || this.count < MIN_INTERVALS) return;
    const overloaded = cadence < 0.78 || this.slow / this.count > 0.25 || this.replacements / this.count > 0.1;
    const comfortable = cadence >= 0.94 && this.slow === 0 && this.replacements === 0;
    if (now < this.cooldownUntil) {
      this.healthy = 0;
    } else if (overloaded) {
      if (this.level !== "low") this.stepDown(now, 1, "overload", 2000);
      this.healthy = 0;
    } else if (comfortable) {
      const next = levels[Math.min(2, levels.indexOf(this.level) + 1)];
      const required = Math.min(MAX_HEALTHY_WINDOWS, HEALTHY_WINDOWS * 2 ** (this.failures.get(next) ?? 0));
      if (next !== this.level && ++this.healthy >= required) {
        this.healthy = 0;
        if (this.change(next, "recovered", now)) {
          this.cooldownUntil = now + 6000;
          this.notify();
        }
      }
    } else this.healthy = 0;
    this.restartWindow(now);
  }
}
