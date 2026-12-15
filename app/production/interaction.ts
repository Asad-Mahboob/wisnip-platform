// Interactive Timeline: the canonical, serializable interaction definition of a `hybrid` production
// (presented as "Interactive Timeline"), its condition language, structural validation and a bounded
// reachability analysis. Pure and client-safe: used by the schema, the runtime controller, Studio
// and the AI tools. See docs/interactive-timeline/architecture.md.
import { z } from "zod";

export type InteractionPrimitive = string | number | boolean;

export type InteractionCondition =
  | { all: InteractionCondition[] }
  | { any: InteractionCondition[] }
  | { not: InteractionCondition }
  | { key: string; op: "eq" | "ne" | "lt" | "lte" | "gt" | "gte"; value: InteractionPrimitive }
  | { key: string; op: "in"; value: InteractionPrimitive[] }
  | { completed: string }
  | { checkpoint: string; outcome: string };

export type InteractionVariable = {
  key: string;
  label: string;
  type: "number" | "boolean" | "choice" | "text";
  default: InteractionPrimitive;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
  maxLength?: number;
  /** Production code may change it on the viewer's behalf (during a checkpoint or a region listing it). */
  viewer: boolean;
  /** Persisted for resume (default true). */
  restore?: boolean;
};

export type InteractionOutcome = {
  id: string;
  label: string;
  when?: InteractionCondition;
  set?: Record<string, InteractionPrimitive>;
  /** Forward-only jump to the start of a later scene. */
  goto?: string;
};

export type InteractionCheckpoint = {
  id: string;
  label: string;
  sceneId: string;
  /** Local frame within the scene where cinematic playback pauses. */
  frame: number;
  prompt: string;
  require?: InteractionCondition;
  requireMessage?: string;
  outcomes: InteractionOutcome[];
  skippable?: boolean;
  ambience?: string;
};

export type InteractionRegion = {
  id: string;
  label: string;
  sceneId: string;
  startFrame: number;
  durationInFrames: number;
  keys: string[];
  hint?: string;
};

export type InteractionRoute = { sceneId: string; when: InteractionCondition };
export type InteractionSound = { id: string; audioElementId: string };

export type InteractionDefinition = {
  version: 1;
  variables: InteractionVariable[];
  checkpoints: InteractionCheckpoint[];
  regions: InteractionRegion[];
  routes: InteractionRoute[];
  sounds: InteractionSound[];
};

export type InteractionState = Record<string, InteractionPrimitive>;

export const INTERACTION_LIMITS = { variables: 64, checkpoints: 32, regions: 32, routes: 64, sounds: 16, outcomes: 8, conditionDepth: 6, conditionNodes: 64 };

const key = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/, "Use a letter followed by letters, digits or underscores (at most 40).");
const id = z.string().min(1).max(100);
const primitive = z.union([z.string().max(200), z.number().finite(), z.boolean()]);
const label = z.string().max(120);

export const interactionConditionSchema: z.ZodType<InteractionCondition> = z.lazy(() => z.union([
  z.strictObject({ all: z.array(interactionConditionSchema).min(1).max(16) }),
  z.strictObject({ any: z.array(interactionConditionSchema).min(1).max(16) }),
  z.strictObject({ not: interactionConditionSchema }),
  z.strictObject({ key, op: z.enum(["eq", "ne", "lt", "lte", "gt", "gte"]), value: primitive }),
  z.strictObject({ key, op: z.literal("in"), value: z.array(primitive).min(1).max(32) }),
  z.strictObject({ completed: id }),
  z.strictObject({ checkpoint: id, outcome: id }),
]));

export const interactionSchema = z.lazy(() => z.strictObject({
  version: z.literal(1),
  variables: z.array(z.strictObject({
    key, label,
    type: z.enum(["number", "boolean", "choice", "text"]),
    default: primitive,
    min: z.number().finite().optional(), max: z.number().finite().optional(), step: z.number().positive().finite().optional(),
    options: z.array(z.string().min(1).max(80)).min(1).max(32).optional(),
    maxLength: z.int().min(1).max(200).optional(),
    viewer: z.boolean(),
    restore: z.boolean().optional(),
  })).max(INTERACTION_LIMITS.variables),
  checkpoints: z.array(z.strictObject({
    id, label, sceneId: id, frame: z.int().nonnegative(),
    prompt: z.string().min(1).max(400),
    require: interactionConditionSchema.optional(),
    requireMessage: z.string().max(300).optional(),
    outcomes: z.array(z.strictObject({
      id, label,
      when: interactionConditionSchema.optional(),
      set: z.record(key, primitive).optional(),
      goto: id.optional(),
    })).min(1).max(INTERACTION_LIMITS.outcomes),
    skippable: z.boolean().optional(),
    ambience: id.optional(),
  })).max(INTERACTION_LIMITS.checkpoints),
  regions: z.array(z.strictObject({
    id, label, sceneId: id, startFrame: z.int().nonnegative(), durationInFrames: z.int().positive(),
    keys: z.array(key).min(1).max(16), hint: z.string().max(300).optional(),
  })).max(INTERACTION_LIMITS.regions),
  routes: z.array(z.strictObject({ sceneId: id, when: interactionConditionSchema })).max(INTERACTION_LIMITS.routes),
  sounds: z.array(z.strictObject({ id, audioElementId: id })).max(INTERACTION_LIMITS.sounds),
}));

export function emptyInteraction(): InteractionDefinition {
  return { version: 1, variables: [], checkpoints: [], regions: [], routes: [], sounds: [] };
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

export type ConditionContext = {
  state: InteractionState;
  /** checkpointId -> outcomeId of completed checkpoints. */
  outcomes: Record<string, string>;
};

export function evaluateCondition(condition: InteractionCondition | undefined, context: ConditionContext): boolean {
  if (!condition) return true;
  if ("all" in condition) return condition.all.every((item) => evaluateCondition(item, context));
  if ("any" in condition) return condition.any.some((item) => evaluateCondition(item, context));
  if ("not" in condition) return !evaluateCondition(condition.not, context);
  if ("completed" in condition) return Object.prototype.hasOwnProperty.call(context.outcomes, condition.completed);
  if ("checkpoint" in condition) return context.outcomes[condition.checkpoint] === condition.outcome;
  const actual = context.state[condition.key];
  if (condition.op === "in") return condition.value.some((value) => value === actual);
  const expected = condition.value;
  switch (condition.op) {
    case "eq": return actual === expected;
    case "ne": return actual !== expected;
    default: {
      if (typeof actual !== "number" || typeof expected !== "number") return false;
      if (condition.op === "lt") return actual < expected;
      if (condition.op === "lte") return actual <= expected;
      if (condition.op === "gt") return actual > expected;
      return actual >= expected;
    }
  }
}

/** First matching outcome; outcomes without `when` match always (the fallback). */
export function selectOutcome(checkpoint: InteractionCheckpoint, context: ConditionContext): InteractionOutcome | null {
  return checkpoint.outcomes.find((outcome) => evaluateCondition(outcome.when, context)) ?? null;
}

export function defaultState(definition: InteractionDefinition): InteractionState {
  return Object.fromEntries(definition.variables.map((variable) => [variable.key, variable.default]));
}

/** Validates one value against its variable. Returns the normalized value or an error message. */
export function coerceValue(variable: InteractionVariable, value: unknown): { ok: true; value: InteractionPrimitive } | { ok: false; error: string } {
  const name = `"${variable.key}"`;
  switch (variable.type) {
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) return { ok: false, error: `${name} must be a finite number.` };
      if (variable.min !== undefined && value < variable.min) return { ok: false, error: `${name} must be at least ${variable.min}.` };
      if (variable.max !== undefined && value > variable.max) return { ok: false, error: `${name} must be at most ${variable.max}.` };
      return { ok: true, value };
    }
    case "boolean":
      return typeof value === "boolean" ? { ok: true, value } : { ok: false, error: `${name} must be true or false.` };
    case "choice":
      return typeof value === "string" && (variable.options ?? []).includes(value) ? { ok: true, value }
        : { ok: false, error: `${name} must be one of: ${(variable.options ?? []).join(", ")}.` };
    case "text":
      if (typeof value !== "string") return { ok: false, error: `${name} must be text.` };
      if (value.length > (variable.maxLength ?? 200)) return { ok: false, error: `${name} is longer than ${variable.maxLength ?? 200} characters.` };
      return { ok: true, value };
  }
}

// ---------------------------------------------------------------------------
// Structural validation (errors reject the production document)
// ---------------------------------------------------------------------------

type SceneShape = { id: string; name?: string; durationInFrames: number; audio: { id: string; category: string; startFrame: number; durationInFrames: number; properties: Record<string, unknown> }[] };
type ProductionShape = { settings: { mode: string }; scenes: SceneShape[]; interaction?: InteractionDefinition };

export type InteractionIssue = { path: (string | number)[]; message: string };

function conditionReferences(condition: InteractionCondition, visit: (ref: { key?: string; checkpoint?: string; outcome?: string }, depth: number) => void, depth = 1): number {
  let nodes = 1;
  visit({}, depth);
  if ("all" in condition) for (const item of condition.all) nodes += conditionReferences(item, visit, depth + 1);
  else if ("any" in condition) for (const item of condition.any) nodes += conditionReferences(item, visit, depth + 1);
  else if ("not" in condition) nodes += conditionReferences(condition.not, visit, depth + 1);
  else if ("completed" in condition) visit({ checkpoint: condition.completed }, depth);
  else if ("checkpoint" in condition) visit({ checkpoint: condition.checkpoint, outcome: condition.outcome }, depth);
  else visit({ key: condition.key }, depth);
  return nodes;
}

export function validateInteraction(production: ProductionShape): InteractionIssue[] {
  const definition = production.interaction;
  if (!definition) return [];
  const issues: InteractionIssue[] = [];
  const add = (path: (string | number)[], message: string) => issues.push({ path: ["interaction", ...path], message });
  if (production.settings.mode !== "hybrid")
    add([], "An interaction definition requires the Interactive Timeline mode (settings.mode \"hybrid\").");

  const sceneIndex = new Map(production.scenes.map((scene, index) => [scene.id, index]));
  const variables = new Map<string, InteractionVariable>();
  definition.variables.forEach((variable, index) => {
    if (variables.has(variable.key)) add(["variables", index, "key"], `Duplicate variable: ${variable.key}`);
    variables.set(variable.key, variable);
    if (variable.type === "number") {
      if (variable.min !== undefined && variable.max !== undefined && variable.min > variable.max) add(["variables", index], "min is greater than max.");
    } else if (variable.min !== undefined || variable.max !== undefined || variable.step !== undefined) add(["variables", index], "min, max and step apply to number variables only.");
    if (variable.type === "choice" && !variable.options?.length) add(["variables", index, "options"], "Choice variables need options.");
    if (variable.type !== "choice" && variable.options) add(["variables", index, "options"], "options apply to choice variables only.");
    const valid = coerceValue(variable, variable.default);
    if (!valid.ok) add(["variables", index, "default"], valid.error);
  });

  const checkpoints = new Map<string, InteractionCheckpoint>();
  const ids = new Set<string>();
  const unique = (value: string, path: (string | number)[]) => {
    if (ids.has(value)) add(path, `Duplicate interaction id: ${value}`);
    ids.add(value);
  };
  for (const checkpoint of definition.checkpoints) checkpoints.set(checkpoint.id, checkpoint);
  const sounds = new Map(definition.sounds.map((sound) => [sound.id, sound]));

  const checkCondition = (condition: InteractionCondition | undefined, path: (string | number)[]) => {
    if (!condition) return;
    let deepest = 0;
    const nodes = conditionReferences(condition, (ref, depth) => {
      deepest = Math.max(deepest, depth);
      if (ref.key && !variables.has(ref.key)) add(path, `Unknown variable in condition: ${ref.key}`);
      if (ref.checkpoint) {
        const target = checkpoints.get(ref.checkpoint);
        if (!target) add(path, `Unknown checkpoint in condition: ${ref.checkpoint}`);
        else if (ref.outcome && !target.outcomes.some((outcome) => outcome.id === ref.outcome))
          add(path, `Checkpoint ${ref.checkpoint} has no outcome ${ref.outcome}.`);
      }
    });
    if (deepest > INTERACTION_LIMITS.conditionDepth) add(path, `Conditions may nest at most ${INTERACTION_LIMITS.conditionDepth} levels.`);
    if (nodes > INTERACTION_LIMITS.conditionNodes) add(path, `Conditions may contain at most ${INTERACTION_LIMITS.conditionNodes} terms.`);
  };

  const positions = new Set<string>();
  definition.checkpoints.forEach((checkpoint, index) => {
    const path = ["checkpoints", index];
    unique(checkpoint.id, [...path, "id"]);
    const scene = sceneIndex.get(checkpoint.sceneId);
    if (scene === undefined) { add([...path, "sceneId"], `Unknown scene: ${checkpoint.sceneId}`); return; }
    if (checkpoint.frame >= production.scenes[scene].durationInFrames) add([...path, "frame"], "The checkpoint frame is outside its scene.");
    const position = checkpoint.sceneId + ":" + checkpoint.frame;
    if (positions.has(position)) add([...path, "frame"], "Two checkpoints share the same frame.");
    positions.add(position);
    checkCondition(checkpoint.require, [...path, "require"]);
    if (checkpoint.ambience && !sounds.has(checkpoint.ambience)) add([...path, "ambience"], `Unknown sound: ${checkpoint.ambience}`);
    const outcomeIds = new Set<string>();
    checkpoint.outcomes.forEach((outcome, o) => {
      const outcomePath = [...path, "outcomes", o];
      if (outcomeIds.has(outcome.id)) add([...outcomePath, "id"], `Duplicate outcome: ${outcome.id}`);
      outcomeIds.add(outcome.id);
      checkCondition(outcome.when, [...outcomePath, "when"]);
      for (const [name, value] of Object.entries(outcome.set ?? {})) {
        const variable = variables.get(name);
        if (!variable) { add([...outcomePath, "set", name], `Unknown variable: ${name}`); continue; }
        const valid = coerceValue(variable, value);
        if (!valid.ok) add([...outcomePath, "set", name], valid.error);
      }
      if (outcome.goto !== undefined) {
        const target = sceneIndex.get(outcome.goto);
        if (target === undefined) add([...outcomePath, "goto"], `Unknown scene: ${outcome.goto}`);
        else if (target <= scene) add([...outcomePath, "goto"], "Outcomes may only jump forward to a later scene (this prevents transition loops).");
      }
    });
  });

  definition.regions.forEach((region, index) => {
    const path = ["regions", index];
    unique(region.id, [...path, "id"]);
    const scene = sceneIndex.get(region.sceneId);
    if (scene === undefined) add([...path, "sceneId"], `Unknown scene: ${region.sceneId}`);
    else if (region.startFrame + region.durationInFrames > production.scenes[scene].durationInFrames)
      add(path, "The region extends beyond its scene.");
    for (const name of region.keys) {
      const variable = variables.get(name);
      if (!variable) add([...path, "keys"], `Unknown variable: ${name}`);
      else if (!variable.viewer) add([...path, "keys"], `Variable ${name} is not viewer-writable.`);
    }
  });

  const routed = new Set<string>();
  definition.routes.forEach((route, index) => {
    const path = ["routes", index];
    if (!sceneIndex.has(route.sceneId)) add([...path, "sceneId"], `Unknown scene: ${route.sceneId}`);
    if (routed.has(route.sceneId)) add([...path, "sceneId"], "A scene may have only one route.");
    routed.add(route.sceneId);
    checkCondition(route.when, [...path, "when"]);
  });

  const audio = new Map(production.scenes.flatMap((scene) => scene.audio.map((clip) => [clip.id, clip] as const)));
  definition.sounds.forEach((sound, index) => {
    unique(sound.id, ["sounds", index, "id"]);
    const clip = audio.get(sound.audioElementId);
    if (!clip) add(["sounds", index, "audioElementId"], `Unknown audio element: ${sound.audioElementId}`);
    else if (clip.properties.interactionOnly !== true)
      add(["sounds", index, "audioElementId"], "Interaction sounds must reference audio marked properties.interactionOnly = true (excluded from timeline playback).");
  });
  return issues;
}

// ---------------------------------------------------------------------------
// Timeline geometry
// ---------------------------------------------------------------------------

export type SceneSpan = { id: string; index: number; start: number; end: number };

export function sceneSpans(scenes: { id: string; durationInFrames: number }[]): SceneSpan[] {
  let start = 0;
  return scenes.map((scene, index) => {
    const span = { id: scene.id, index, start, end: start + scene.durationInFrames };
    start = span.end;
    return span;
  });
}

/** Checkpoints with their global frame, in timeline order. */
export function placedCheckpoints(definition: InteractionDefinition, spans: SceneSpan[]) {
  const byScene = new Map(spans.map((span) => [span.id, span]));
  return definition.checkpoints.flatMap((checkpoint) => {
    const span = byScene.get(checkpoint.sceneId);
    return span ? [{ checkpoint, scene: span, global: span.start + checkpoint.frame }] : [];
  }).sort((a, b) => a.global - b.global);
}

// ---------------------------------------------------------------------------
// Analysis (warnings; bounded abstract execution)
// ---------------------------------------------------------------------------

export type InteractionAnalysis = {
  warnings: string[];
  paths: number;
  bounded: boolean;
  reachable: { scenes: string[]; checkpoints: string[]; outcomes: string[] };
};

function collectConstants(condition: InteractionCondition | undefined, into: Map<string, Set<InteractionPrimitive>>) {
  if (!condition) return;
  if ("all" in condition) condition.all.forEach((item) => collectConstants(item, into));
  else if ("any" in condition) condition.any.forEach((item) => collectConstants(item, into));
  else if ("not" in condition) collectConstants(condition.not, into);
  else if ("key" in condition) {
    const set = into.get(condition.key) ?? new Set();
    for (const value of Array.isArray(condition.value) ? condition.value : [condition.value]) set.add(value);
    into.set(condition.key, set);
  }
}

function candidates(variable: InteractionVariable, constants: Set<InteractionPrimitive> | undefined): InteractionPrimitive[] {
  const values = new Set<InteractionPrimitive>([variable.default]);
  if (variable.type === "boolean") { values.add(true); values.add(false); }
  else if (variable.type === "choice") for (const option of variable.options ?? []) values.add(option);
  else if (variable.type === "number") {
    if (variable.min !== undefined) values.add(variable.min);
    if (variable.max !== undefined) values.add(variable.max);
    const delta = variable.step ?? 1e-6;
    for (const constant of constants ?? []) if (typeof constant === "number") for (const v of [constant - delta, constant, constant + delta])
      if ((variable.min === undefined || v >= variable.min) && (variable.max === undefined || v <= variable.max)) values.add(v);
  } else {
    values.add("");
    for (const constant of constants ?? []) if (typeof constant === "string") values.add(constant);
  }
  return [...values];
}

export type WalkStep = { sceneId: string; checkpoint?: string; outcome?: string };

/**
 * Walks the production once for a fixed choice of viewer values: scenes in order, skipping routed-out
 * scenes and jumped-over ranges, completing each checkpoint on the path with the first matching outcome.
 * Linear in the number of scenes (jumps are forward-only). `blockedAt` is set when a checkpoint's
 * requirement cannot be met with these values.
 */
export function walkPath(production: ProductionShape, viewerValues: InteractionState) {
  const definition = production.interaction!;
  const spans = sceneSpans(production.scenes);
  const routes = new Map(definition.routes.map((route) => [route.sceneId, route.when]));
  const state: InteractionState = { ...defaultState(definition), ...viewerValues };
  const outcomes: Record<string, string> = {};
  const steps: WalkStep[] = [];
  let skipUntil = -1;
  let blockedAt: string | undefined;
  for (const span of spans) {
    if (span.index < skipUntil) continue;
    if (!evaluateCondition(routes.get(span.id), { state, outcomes })) continue;
    steps.push({ sceneId: span.id });
    const inScene = definition.checkpoints.filter((c) => c.sceneId === span.id).sort((a, b) => a.frame - b.frame);
    for (const checkpoint of inScene) {
      if (!evaluateCondition(checkpoint.require, { state, outcomes }) && !checkpoint.skippable) { blockedAt = checkpoint.id; break; }
      const outcome = selectOutcome(checkpoint, { state, outcomes });
      if (!outcome) { blockedAt = checkpoint.id; break; }
      outcomes[checkpoint.id] = outcome.id;
      Object.assign(state, outcome.set ?? {});
      steps.push({ sceneId: span.id, checkpoint: checkpoint.id, outcome: outcome.id });
      if (outcome.goto) {
        skipUntil = spans.find((s) => s.id === outcome.goto)?.index ?? -1;
        break;
      }
    }
    if (blockedAt) break;
  }
  return { steps, state, outcomes, blockedAt, ended: !blockedAt };
}

const MAX_COMBINATIONS = 512;

export function analyzeInteraction(production: ProductionShape & { scenes: (SceneShape & { name?: string })[] }): InteractionAnalysis {
  const definition = production.interaction;
  if (!definition) return { warnings: [], paths: 0, bounded: false, reachable: { scenes: production.scenes.map((s) => s.id), checkpoints: [], outcomes: [] } };
  const warnings: string[] = [];
  const constants = new Map<string, Set<InteractionPrimitive>>();
  for (const checkpoint of definition.checkpoints) {
    collectConstants(checkpoint.require, constants);
    for (const outcome of checkpoint.outcomes) collectConstants(outcome.when, constants);
  }
  for (const route of definition.routes) collectConstants(route.when, constants);
  const viewer = definition.variables.filter((variable) => variable.viewer);
  const domains = viewer.map((variable) => candidates(variable, constants.get(variable.key)));
  let combinations = domains.reduce((n, d) => n * d.length, 1);
  const bounded = combinations > MAX_COMBINATIONS;
  combinations = Math.min(combinations, MAX_COMBINATIONS);

  const scenes = new Set<string>(), checkpoints = new Set<string>(), outcomes = new Set<string>();
  let ended = 0;
  const blocked = new Map<string, number>();
  for (let n = 0; n < combinations; n++) {
    // Mixed-radix enumeration; when bounded, a stride spreads samples over the space.
    let index = bounded ? Math.floor(n * (domains.reduce((a, d) => a * d.length, 1) / combinations)) : n;
    const values: InteractionState = {};
    viewer.forEach((variable, i) => { values[variable.key] = domains[i][index % domains[i].length]; index = Math.floor(index / domains[i].length); });
    const walk = walkPath(production, values);
    for (const step of walk.steps) {
      scenes.add(step.sceneId);
      if (step.checkpoint) checkpoints.add(step.checkpoint);
      if (step.checkpoint && step.outcome) outcomes.add(step.checkpoint + ":" + step.outcome);
    }
    if (walk.ended) ended++;
    else if (walk.blockedAt) blocked.set(walk.blockedAt, (blocked.get(walk.blockedAt) ?? 0) + 1);
  }
  const name = (sceneId: string) => {
    const scene = production.scenes.find((s) => s.id === sceneId);
    return scene?.name ? `"${scene.name}"` : sceneId;
  };
  for (const scene of production.scenes) if (!scenes.has(scene.id)) warnings.push(`Scene ${name(scene.id)} is unreachable on every analysed path.`);
  for (const checkpoint of definition.checkpoints) {
    if (!checkpoints.has(checkpoint.id) && scenes.has(checkpoint.sceneId) && !blocked.has(checkpoint.id))
      warnings.push(`Checkpoint "${checkpoint.label}" is never reached (an earlier jump always skips it).`);
    for (const outcome of checkpoint.outcomes)
      if (checkpoints.has(checkpoint.id) && !outcomes.has(checkpoint.id + ":" + outcome.id))
        warnings.push(`Outcome "${outcome.label}" of checkpoint "${checkpoint.label}" never matches (an earlier outcome always wins, or its condition cannot hold).`);
    if (!checkpoint.require && !viewer.length && !checkpoint.skippable)
      warnings.push(`Checkpoint "${checkpoint.label}" has no requirement and no viewer-writable variable; it only waits for Continue.`);
    if (blocked.get(checkpoint.id) === combinations)
      warnings.push(`Checkpoint "${checkpoint.label}" can never be completed: its requirement fails for every viewer value.`);
  }
  if (combinations > 0 && ended === 0) warnings.push("No analysed path reaches the end of the production.");
  // Narration cut by a checkpoint resumes mid-sentence.
  for (const checkpoint of definition.checkpoints) {
    const scene = production.scenes.find((s) => s.id === checkpoint.sceneId);
    for (const clip of scene?.audio ?? [])
      if (clip.category === "narration" && clip.startFrame < checkpoint.frame && clip.startFrame + clip.durationInFrames > checkpoint.frame)
        warnings.push(`Narration "${clip.id}" spans checkpoint "${checkpoint.label}" and will be cut mid-sentence; place the checkpoint at a narration boundary.`);
  }
  if (bounded) warnings.push(`Analysis sampled ${MAX_COMBINATIONS} of the viewer value combinations; results are indicative.`);
  return { warnings, paths: combinations, bounded, reachable: { scenes: [...scenes], checkpoints: [...checkpoints], outcomes: [...outcomes] } };
}
