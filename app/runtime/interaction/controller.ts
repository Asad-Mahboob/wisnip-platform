// Interactive Timeline controller: shared production state, blocking checkpoints, continuous regions,
// conditional scenes and branching over one linear frame timeline. Pure TypeScript (no DOM), owned by
// ProductionRuntime, so browsers, the headless renderer and unit tests run identical logic.
//
// Policies:
//   viewer    — checkpoints block playback; forward seeks are clamped to the first incomplete
//               checkpoint on the path; routing applies. Public players and "Test as viewer".
//   canonical — nothing blocks; a checkpoint that is passed is completed with its first matching
//               outcome (defaults), and routing applies. MP4 export and default headless capture.
//   author    — nothing blocks, nothing is routed or auto-completed; state is edited by hand.
//               Studio authoring scrub, so every scene of every branch can be inspected.
import {
  coerceValue, defaultState, evaluateCondition, placedCheckpoints, sceneSpans, selectOutcome,
  type InteractionCheckpoint, type InteractionDefinition, type InteractionRegion,
  type InteractionState, type SceneSpan,
} from "../../production/interaction";
import type { Production } from "../../production/types";

export type InteractionPolicy = "viewer" | "canonical" | "author";

export type InteractionView = {
  policy: InteractionPolicy;
  state: InteractionState;
  /** The checkpoint playback is blocked on, if any. */
  checkpoint: { id: string; label: string; prompt: string; ready: boolean; requireMessage?: string; skippable: boolean; sceneId: string } | null;
  region: { id: string; label: string; keys: string[]; hint?: string } | null;
  completed: string[];
  outcomes: Record<string, string>;
  version: number;
};

export type InteractionSession = {
  version: 1;
  fingerprint: string;
  state: InteractionState;
  completions: Completion[];
};

type Completion = {
  checkpointId: string;
  outcome: string;
  /** Global frame of the checkpoint. */
  frame: number;
  /** State just before completion (restored when the checkpoint is reopened by seeking back). */
  before: InteractionState;
  /** Scene indices skipped by the outcome's jump: (from, to) exclusive. */
  jump?: { from: number; to: number };
};

export type InteractionResult = { ok: true } | { ok: false; error: string };
export type CompletionResult = { ok: true; outcome: string; goto?: number } | { ok: false; error: string };

type Placed = { checkpoint: InteractionCheckpoint; scene: SceneSpan; global: number };

/** Small, stable string hash (FNV-1a) used to fingerprint the definition for persisted sessions. */
function fingerprintOf(value: unknown): string {
  const text = JSON.stringify(value);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0") + ":" + text.length;
}

export class InteractionController {
  readonly definition: InteractionDefinition;
  readonly fingerprint: string;
  private readonly spans: SceneSpan[];
  private readonly placed: Placed[];
  private readonly total: number;
  private readonly variables: Map<string, InteractionDefinition["variables"][number]>;
  private readonly routes: Map<string, InteractionDefinition["routes"][number]["when"]>;
  private state: InteractionState;
  private completions: Completion[] = [];
  /** State when each open checkpoint was first reached (what reopening it restores). */
  private entered = new Map<string, InteractionState>();
  private policy: InteractionPolicy;
  private version = 0;
  private presented = "|";
  private listeners = new Set<() => void>();

  constructor(production: Pick<Production, "scenes" | "interaction">, policy: InteractionPolicy = "viewer") {
    if (!production.interaction) throw new Error("The production has no interaction definition.");
    this.definition = production.interaction;
    this.fingerprint = fingerprintOf([this.definition, production.scenes.map((s) => [s.id, s.durationInFrames])]);
    this.spans = sceneSpans(production.scenes);
    this.total = this.spans.at(-1)?.end ?? 0;
    this.placed = placedCheckpoints(this.definition, this.spans);
    this.variables = new Map(this.definition.variables.map((v) => [v.key, v]));
    this.routes = new Map(this.definition.routes.map((r) => [r.sceneId, r.when]));
    this.state = defaultState(this.definition);
    this.policy = policy;
  }

  // ---- observation -------------------------------------------------------

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private changed(): void {
    this.version++;
    for (const listener of [...this.listeners]) {
      try { listener(); } catch (error) { console.error("Interaction listener failed:", error); }
    }
  }

  getPolicy(): InteractionPolicy { return this.policy; }

  setPolicy(policy: InteractionPolicy): void {
    if (policy === this.policy) return;
    this.policy = policy;
    this.changed();
  }

  getState(): InteractionState { return { ...this.state }; }

  outcomes(): Record<string, string> {
    return Object.fromEntries(this.completions.map((c) => [c.checkpointId, c.outcome]));
  }

  private context() { return { state: this.state, outcomes: this.outcomes() }; }

  private sceneAt(frame: number): SceneSpan | undefined {
    return this.spans.find((span) => frame >= span.start && frame < span.end);
  }

  // ---- path --------------------------------------------------------------

  /** Whether a scene is on the current path: its route holds and no recorded jump skips it. */
  isSceneEligible(index: number): boolean {
    if (this.policy === "author") return true;
    const span = this.spans[index];
    if (!span) return false;
    if (this.completions.some((c) => c.jump && index > c.jump.from && index < c.jump.to)) return false;
    return evaluateCondition(this.routes.get(span.id), this.context());
  }

  private onPath(placed: Placed): boolean {
    return this.isSceneEligible(placed.scene.index);
  }

  private completed(id: string): boolean {
    return this.completions.some((c) => c.checkpointId === id);
  }

  /** The checkpoint playback is blocked on at `frame` (viewer policy only). */
  blockedAt(frame: number): Placed | null {
    if (this.policy !== "viewer") return null;
    return this.placed.find((p) => p.global === frame && !this.completed(p.checkpoint.id) && this.onPath(p)) ?? null;
  }

  /** Global frame of the next incomplete on-path checkpoint strictly after `frame` (viewer policy). */
  barrierAfter(frame: number): number | null {
    if (this.policy !== "viewer") return null;
    return this.placed.find((p) => p.global > frame && !this.completed(p.checkpoint.id) && this.onPath(p))?.global ?? null;
  }

  /**
   * Where a forward seek may land: the first incomplete on-path checkpoint between `from` (exclusive
   * unless it is blocking there) and `to`. Backward seeks are not clamped.
   */
  clampSeek(from: number, to: number): number {
    if (this.policy !== "viewer" || to <= from) return to;
    const stop = this.placed.find((p) => p.global >= from && p.global < to && !this.completed(p.checkpoint.id) && this.onPath(p));
    return stop ? stop.global : to;
  }

  /**
   * Applies the effect of moving from `from` to `to`: seeking back reopens completions at or after the
   * target (restoring the state they replaced and removing their jumps); seeking to the very start
   * restarts the interaction. In the canonical policy, checkpoints passed going forward are completed;
   * the returned frame is where a completed outcome's jump continues (or null).
   */
  move(from: number, to: number): number | null {
    if (to <= 0 && (this.completions.length || JSON.stringify(this.state) !== JSON.stringify(defaultState(this.definition)))) {
      if (this.policy !== "author") { this.reset(); return null; }
    }
    if (to < from && this.policy !== "author") {
      const reopened = this.completions.filter((c) => c.frame >= to);
      if (reopened.length) {
        this.state = { ...reopened[0].before };
        this.completions = this.completions.filter((c) => c.frame < to);
        this.entered.clear();
        this.changed();
      }
      return null;
    }
    if (to > from && this.policy === "canonical") {
      for (const placed of this.placed) {
        if (placed.global < from || placed.global > to || this.completed(placed.checkpoint.id) || !this.onPath(placed)) continue;
        const result = this.completeAt(placed);
        if (result.ok && result.goto !== undefined) return result.goto;
      }
    }
    return null;
  }

  /**
   * Routing: when `frame` lies in a scene that is not on the path, the start of the next eligible scene
   * (or the end of the production). Null when the frame is on the path.
   */
  redirect(frame: number): number | null {
    if (this.policy === "author") return null;
    const span = this.sceneAt(frame);
    if (!span || this.isSceneEligible(span.index)) return null;
    for (let index = span.index + 1; index < this.spans.length; index++)
      if (this.isSceneEligible(index)) return this.spans[index].start;
    return this.total;
  }

  activeRegion(frame: number): InteractionRegion | null {
    const span = this.sceneAt(frame);
    if (!span) return null;
    const local = frame - span.start;
    return this.definition.regions.find((r) => r.sceneId === span.id && local >= r.startFrame && local < r.startFrame + r.durationInFrames) ?? null;
  }

  view(frame: number): InteractionView {
    const blocked = this.blockedAt(frame);
    const region = this.activeRegion(frame);
    // Blocking and regions are derived from the position, not stored state. The version must still change
    // when they do, because hosts and the sandbox forward the view only when its version changes.
    const presented = (blocked?.checkpoint.id ?? "") + "|" + (region?.id ?? "");
    if (presented !== this.presented) {
      this.presented = presented;
      this.version++;
    }
    const outcomes = this.outcomes();
    return {
      policy: this.policy,
      state: { ...this.state },
      checkpoint: blocked ? {
        id: blocked.checkpoint.id, label: blocked.checkpoint.label, prompt: blocked.checkpoint.prompt, sceneId: blocked.checkpoint.sceneId,
        ready: evaluateCondition(blocked.checkpoint.require, { state: this.state, outcomes }),
        requireMessage: blocked.checkpoint.requireMessage, skippable: !!blocked.checkpoint.skippable,
      } : null,
      region: region ? { id: region.id, label: region.label, keys: [...region.keys], hint: region.hint } : null,
      completed: Object.keys(outcomes),
      outcomes,
      version: this.version,
    };
  }

  // ---- changes -----------------------------------------------------------

  /**
   * Writes variables. Viewer writes (from production code) need a viewer-writable variable and an active
   * reason: a blocking checkpoint, or a region listing the key (or the author policy). Author writes
   * (Studio, AI test harness acting as author) may set any variable. All values are type-checked.
   */
  set(values: Record<string, unknown>, frame: number, origin: "viewer" | "author" = "viewer"): InteractionResult {
    const entries = Object.entries(values);
    if (!entries.length) return { ok: true };
    if (entries.length > 32) return { ok: false, error: "Too many values in one update." };
    const blocked = this.blockedAt(frame);
    const region = this.activeRegion(frame);
    if (blocked && !this.entered.has(blocked.checkpoint.id)) this.entered.set(blocked.checkpoint.id, { ...this.state });
    const next: InteractionState = {};
    for (const [key, value] of entries) {
      const variable = this.variables.get(key);
      if (!variable) return { ok: false, error: `Unknown interaction variable "${key}".` };
      if (origin === "viewer") {
        if (!variable.viewer) return { ok: false, error: `"${key}" is not viewer-writable.` };
        if (this.policy !== "author" && !blocked && !region?.keys.includes(key))
          return { ok: false, error: `"${key}" can only change during a checkpoint or an interaction region that lists it.` };
      }
      const coerced = coerceValue(variable, value);
      if (!coerced.ok) return coerced;
      next[key] = coerced.value;
    }
    if (entries.every(([key]) => this.state[key] === next[key])) return { ok: true };
    this.state = { ...this.state, ...next };
    this.changed();
    return { ok: true };
  }

  /** Completes the checkpoint blocking at `frame`, optionally submitting values first (one atomic step). */
  complete(frame: number, values?: Record<string, unknown>, options: { skip?: boolean } = {}): CompletionResult {
    const placed = this.blockedAt(frame);
    if (!placed) return { ok: false, error: "No checkpoint is waiting for completion." };
    const before = this.state;
    const reached = this.entered.get(placed.checkpoint.id) ?? before;
    if (values && Object.keys(values).length) {
      const result = this.set(values, frame, "viewer");
      if (!result.ok) return result;
    }
    const skip = options.skip && placed.checkpoint.skippable;
    if (!skip && !evaluateCondition(placed.checkpoint.require, this.context())) {
      if (this.state !== before) { this.state = before; this.changed(); }
      return { ok: false, error: placed.checkpoint.requireMessage || "The interaction is not complete yet." };
    }
    return this.completeAt(placed, reached);
  }

  private completeAt(placed: Placed, before = this.state): CompletionResult {
    const outcome = selectOutcome(placed.checkpoint, this.context());
    if (!outcome) return { ok: false, error: "No outcome matches the interaction result." };
    const completion: Completion = { checkpointId: placed.checkpoint.id, outcome: outcome.id, frame: placed.global, before: { ...before } };
    if (outcome.set) for (const [key, value] of Object.entries(outcome.set)) {
      const variable = this.variables.get(key);
      const coerced = variable ? coerceValue(variable, value) : null;
      if (coerced?.ok) this.state = { ...this.state, [key]: coerced.value };
    }
    let goto: number | undefined;
    if (outcome.goto) {
      const target = this.spans.find((s) => s.id === outcome.goto);
      if (target && target.index > placed.scene.index) {
        completion.jump = { from: placed.scene.index, to: target.index };
        goto = target.start;
      }
    }
    this.completions = [...this.completions.filter((c) => c.checkpointId !== placed.checkpoint.id), completion].sort((a, b) => a.frame - b.frame);
    this.entered.delete(placed.checkpoint.id);
    this.changed();
    return { ok: true, outcome: outcome.id, ...(goto !== undefined ? { goto } : {}) };
  }

  reset(): void {
    this.state = defaultState(this.definition);
    this.completions = [];
    this.entered.clear();
    this.changed();
  }

  // ---- persistence -------------------------------------------------------

  serialize(): InteractionSession {
    const restorable = Object.fromEntries(Object.entries(this.state).filter(([key]) => this.variables.get(key)?.restore !== false));
    return { version: 1, fingerprint: this.fingerprint, state: restorable, completions: this.completions.map((c) => ({ ...c, before: { ...c.before } })) };
  }

  /** Restores a saved session. Sessions of a different definition, or with invalid content, are ignored. */
  restore(session: unknown): boolean {
    const value = session as Partial<InteractionSession> | null;
    if (!value || value.version !== 1 || value.fingerprint !== this.fingerprint || typeof value.state !== "object" || !Array.isArray(value.completions)) return false;
    const state = defaultState(this.definition);
    for (const [key, raw] of Object.entries(value.state ?? {})) {
      const variable = this.variables.get(key);
      const coerced = variable ? coerceValue(variable, raw) : null;
      if (coerced?.ok) state[key] = coerced.value;
    }
    const completions: Completion[] = [];
    for (const item of value.completions.slice(0, this.placed.length)) {
      const placed = this.placed.find((p) => p.checkpoint.id === item?.checkpointId);
      if (!placed || !placed.checkpoint.outcomes.some((o) => o.id === item.outcome)) return false;
      const outcome = placed.checkpoint.outcomes.find((o) => o.id === item.outcome)!;
      const target = outcome.goto ? this.spans.find((s) => s.id === outcome.goto) : undefined;
      completions.push({ checkpointId: placed.checkpoint.id, outcome: outcome.id, frame: placed.global,
        before: { ...defaultState(this.definition), ...(item.before && typeof item.before === "object" ? item.before : {}) },
        ...(target && target.index > placed.scene.index ? { jump: { from: placed.scene.index, to: target.index } } : {}) });
    }
    this.state = state;
    this.completions = completions.sort((a, b) => a.frame - b.frame);
    this.changed();
    return true;
  }

  /** Global frames of checkpoints (for markers and AI tests). */
  checkpoints(): { id: string; label: string; frame: number; sceneId: string; completed: boolean; onPath: boolean }[] {
    return this.placed.map((p) => ({ id: p.checkpoint.id, label: p.checkpoint.label, frame: p.global, sceneId: p.scene.id,
      completed: this.completed(p.checkpoint.id), onPath: this.onPath(p) }));
  }
}
