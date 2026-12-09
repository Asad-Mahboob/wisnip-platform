// The requirements contract: what the administrator asked for, derived once at the start of a
// production job, persisted, given to every stage and checked against the final result. Explicit
// statements in the request (and explicit fields in the brief) always override model
// interpretation, so "interactive, no narration" can never come back as a narrated film.
import { z } from "zod";
import type { Production } from "../../production";

export const requirementsSchema = z.object({
  contentType: z.enum(["flow", "production", "library-entry"]).describe("flow = Summary + optional Exploration in a Flow; production = a standalone Studio production; library-entry = a Library body"),
  productionMode: z.enum(["timeline", "interactive", "hybrid"]).describe("timeline = a film played over time; interactive = self-paced, learner-driven; hybrid = both"),
  interaction: z.string().max(1200).default("").describe("What the learner manipulates and observes (interactive/hybrid only)"),
  narration: z.boolean(),
  music: z.boolean(),
  subtitles: z.boolean(),
  targetSeconds: z.int().min(10).max(1800).nullable().describe("Timeline length; null for interactive productions"),
  orientation: z.enum(["landscape", "portrait"]),
  language: z.enum(["en", "hi"]),
  audience: z.string().max(200),
  exploration: z.boolean().describe("A Flow also gets an interactive Exploration production"),
  libraryEntries: z.boolean().describe("Create or reuse Library entries for key terms and link them"),
  deliverables: z.array(z.string().max(200)).max(12),
  exclusions: z.array(z.string().max(200)).max(12).describe("Things the request rules out"),
  constraints: z.array(z.string().max(300)).max(16).describe("Explicit statements from the request that must hold in the result"),
});
export type Requirements = z.infer<typeof requirementsSchema>;

/** Fields set explicitly (brief form or unambiguous request wording). These win over the model's reading. */
export type ExplicitRequirements = Partial<Pick<Requirements, "productionMode" | "narration" | "music" | "subtitles" | "targetSeconds" |
  "orientation" | "language" | "exploration" | "libraryEntries" | "contentType">>;

const has = (text: string, pattern: RegExp) => pattern.test(text);

/** Unambiguous statements in the request text. Conservative: only clear wording counts. */
export function explicitFromText(request: string): ExplicitRequirements {
  const text = " " + request.toLowerCase().replace(/\s+/g, " ") + " ";
  const out: ExplicitRequirements = {};
  const negated = (word: string) => new RegExp(`\\b(?:no|not|without|skip|exclude|don'?t (?:add|use|include|want))\\s+(?:any\\s+)?(?:\\w+\\s+)?${word}`);
  const interactive = has(text, /\b(interactive|self-paced|simulation|simulator|playground|manipulat\w*|explorable|sandbox)\b/);
  const film = has(text, /\b(film|video|movie|cinematic|narrated|documentary|timeline)\b/);
  if (interactive && !film) out.productionMode = "interactive";
  else if (interactive && film) out.productionMode = "hybrid";
  if (has(text, negated("(narration|narrator|voice[- ]?over|voice)")) || has(text, /\bsilent\b/)) out.narration = false;
  else if (has(text, /\b(narrated|with narration|voice[- ]?over|narrator)\b/)) out.narration = true;
  if (has(text, negated("(music|score|soundtrack)")) || has(text, /\bsilent\b/)) out.music = false;
  else if (has(text, /\b(with (?:a )?(?:music|score|soundtrack))\b/)) out.music = true;
  if (has(text, negated("(subtitles?|captions?)"))) out.subtitles = false;
  if (has(text, /\b(portrait|vertical|9:16|mobile-first)\b/)) out.orientation = "portrait";
  else if (has(text, /\b(landscape|horizontal|16:9|widescreen)\b/)) out.orientation = "landscape";
  if (has(text, /\b(hindi|हिन्दी|हिंदी)\b/)) out.language = "hi";
  const duration = /(\d+(?:\.\d+)?)\s*(?:-|–|to)?\s*(seconds?|secs?|s\b|minutes?|mins?)/.exec(text);
  if (duration) out.targetSeconds = Math.round(Number(duration[1]) * (/^m/.test(duration[2]) ? 60 : 1));
  if (has(text, /\b(no|without) (an? )?exploration\b/)) out.exploration = false;
  else if (has(text, /\bexploration\b/)) out.exploration = true;
  if (has(text, /\b(no|without) library\b/)) out.libraryEntries = false;
  if (has(text, /\blibrary (entry|body|page)\b/) && !has(text, /\bflow\b/)) out.contentType = "library-entry";
  else if (has(text, /\bflow\b/)) out.contentType = "flow";
  return out;
}

/** Defaults that follow from the mode when nothing explicit says otherwise. */
export function resolveRequirements(model: Requirements, explicit: ExplicitRequirements): Requirements {
  const merged: Requirements = { ...model, ...Object.fromEntries(Object.entries(explicit).filter(([, v]) => v !== undefined)) };
  if (merged.productionMode === "interactive") {
    // Self-paced productions are not films: no forced narration, score or timeline.
    if (explicit.narration === undefined) merged.narration = false;
    if (explicit.music === undefined) merged.music = false;
    if (explicit.subtitles === undefined) merged.subtitles = false;
    if (explicit.targetSeconds === undefined) merged.targetSeconds = null;
  }
  if (!merged.narration && explicit.subtitles === undefined) merged.subtitles = false;
  if (merged.productionMode !== "interactive" && merged.targetSeconds === null) merged.targetSeconds = 90;
  if (merged.contentType !== "flow") merged.exploration = false;
  return merged;
}

/** A deterministic fallback when the model cannot be asked (or fails): explicit fields plus safe defaults. */
export function defaultRequirements(request: string, explicit: ExplicitRequirements, audience = "curious learners aged 14+"): Requirements {
  return resolveRequirements({ contentType: "production", productionMode: "timeline", interaction: "", narration: true, music: true, subtitles: true,
    targetSeconds: 90, orientation: "landscape", language: "en", audience, exploration: false, libraryEntries: false,
    deliverables: [], exclusions: [], constraints: [request.slice(0, 300)] }, explicit);
}

export type RequirementCheck = { requirement: string; status: "met" | "violated" | "warning"; detail: string };

/** Validates a production against the requirements. Violations block "complete"; warnings are reported. */
export function checkRequirements(req: Requirements, production: Production): RequirementCheck[] {
  const checks: RequirementCheck[] = [];
  const push = (requirement: string, ok: boolean, detail: string, severity: "violated" | "warning" = "violated") =>
    checks.push({ requirement, status: ok ? "met" : severity, detail });
  const clips = production.scenes.flatMap((scene) => scene.audio.filter((clip) => clip.enabled).map((clip) => ({ scene, clip })));
  const narration = clips.filter(({ clip }) => clip.category === "narration");
  const music = clips.filter(({ clip }) => clip.category === "score" || clip.category === "soundtrack");
  const cues = production.scenes.reduce((n, scene) => n + scene.subtitles.reduce((m, track) => m + track.cues.length, 0), 0);
  push("mode", production.settings.mode === req.productionMode, `Production mode is ${production.settings.mode}; required ${req.productionMode}.`);
  if (req.narration) push("narration", narration.length > 0, narration.length ? `${narration.length} narration clip(s).` : "Narration was required but none exists.");
  else push("no narration", narration.length === 0, narration.length ? `${narration.length} narration clip(s) exist although narration was excluded.` : "No narration, as required.");
  if (req.music) push("music", music.length > 0, music.length ? `${music.length} score clip(s).` : "Music was required but none exists.", "warning");
  else push("no music", music.length === 0, music.length ? `${music.length} score clip(s) exist although music was excluded.` : "No music, as required.");
  if (!req.subtitles) push("no subtitles", cues === 0, cues ? `${cues} subtitle cue(s) exist although subtitles were excluded.` : "No subtitles, as required.");
  else if (req.narration) {
    const missing = production.scenes.filter((scene) => scene.audio.some((c) => c.enabled && c.category === "narration") &&
      !scene.subtitles.some((track) => track.cues.length));
    push("subtitles", missing.length === 0, missing.length ? `Narrated scenes without subtitles: ${missing.map((s) => s.name).join(", ")}.` : `${cues} subtitle cue(s).`);
  }
  const portrait = production.settings.height > production.settings.width;
  push("orientation", (req.orientation === "portrait") === portrait, `${production.settings.width}×${production.settings.height}; required ${req.orientation}.`);
  const languages = new Set(narration.flatMap(({ clip }) => clip.source.type === "narration" ? [clip.source.language] : []));
  if (languages.size) push("language", [...languages].every((l) => l === req.language), `Narration language: ${[...languages].join(", ")}; required ${req.language}.`);
  if (req.productionMode !== "interactive" && req.targetSeconds) {
    const seconds = production.scenes.reduce((n, scene) => n + scene.durationInFrames, 0) / production.settings.fps;
    const ratio = seconds / req.targetSeconds;
    push("duration", ratio > 0.6 && ratio < 1.6, `${seconds.toFixed(0)} s against a target of about ${req.targetSeconds} s.`, "warning");
  }
  if (req.productionMode !== "timeline") {
    const code = production.scenes.map((scene) => scene.code?.source ?? "").join("\n");
    push("interaction", /\bon(Click|Change|Input|PointerDown|PointerMove|KeyDown)\b|useState|useReducer/.test(code),
      "Interactive productions need learner-controlled state (controls or pointer handlers).");
  }
  return checks;
}

export function describeRequirements(req: Requirements) {
  return [
    `Content: ${req.contentType}; mode: ${req.productionMode}${req.productionMode !== "timeline" ? ` (interaction: ${req.interaction || "to design"})` : ""}.`,
    `Audio: narration ${req.narration ? "yes" : "NO"}, music ${req.music ? "yes" : "NO"}, subtitles ${req.subtitles ? "yes" : "NO"}.`,
    `${req.targetSeconds ? `About ${req.targetSeconds} s, ` : ""}${req.orientation}, language ${req.language}, audience ${req.audience}.`,
    req.exclusions.length ? `Excluded: ${req.exclusions.join("; ")}.` : "",
    req.constraints.length ? `Must hold: ${req.constraints.join("; ")}.` : "",
  ].filter(Boolean).join("\n");
}
