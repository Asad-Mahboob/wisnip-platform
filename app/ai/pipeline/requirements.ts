// The requirements contract: what the administrator asked for, derived once at the start of a
// production job, persisted, given to every stage and checked against the final result. Explicit
// statements in the request (and explicit fields in the brief) always override model
// interpretation, so "interactive, no narration" can never come back as a narrated film.
import { z } from "zod";
import type { Production } from "../../production";

export const requirementsSchema = z.object({
  purpose: z.enum(["educational", "artistic", "entertainment", "mixed"]).default("educational")
    .describe("educational = teaches something; artistic = artwork/illustration/mood piece; entertainment = story, animation, anime; mixed = several"),
  factual: z.boolean().default(true).describe("The content makes real-world claims (science, history…) that must be researched and fact-checked"),
  exactFrames: z.int().min(1).max(30 * 60 * 30).nullable().default(null).describe("An exact frame count stated by the request (1 = a single still image); null otherwise"),
  contentType: z.enum(["flow", "production", "library-entry"]).describe("flow = Summary + optional Exploration in a Flow; production = a standalone Studio production; library-entry = a Library body"),
  productionMode: z.enum(["timeline", "interactive", "hybrid"]).describe("timeline = a film played over time; interactive = self-paced, learner-driven; hybrid = both"),
  interaction: z.string().max(1200).default("").describe("What the learner manipulates and observes (interactive/hybrid only)"),
  narration: z.boolean(),
  music: z.boolean(),
  subtitles: z.boolean(),
  targetSeconds: z.number().min(0).max(1800).nullable().describe("Timeline length in seconds; null for interactive productions and single stills"),
  orientation: z.enum(["landscape", "portrait"]),
  language: z.enum(["en", "hi"]),
  audience: z.string().max(200),
  exploration: z.boolean().describe("A Flow also gets an interactive Exploration production"),
  libraryEntries: z.boolean().describe("Create or reuse Library entries for key terms and link them"),
  deliverables: z.array(z.string().max(200)).max(12),
  exclusions: z.array(z.string().max(200)).max(12).describe("Things the request rules out"),
  constraints: z.array(z.string().max(300)).max(16).describe("MANDATORY: explicit statements from the request that must hold in the result"),
  delegated: z.array(z.string().max(300)).max(12).default([]).describe("Creative decisions the request leaves to the studio (style, technique, palette, structure…)"),
});
export type Requirements = z.infer<typeof requirementsSchema>;

/** Fields set explicitly (brief form or unambiguous request wording). These win over the model's reading. */
export type ExplicitRequirements = Partial<Pick<Requirements, "productionMode" | "narration" | "music" | "subtitles" | "targetSeconds" |
  "orientation" | "language" | "exploration" | "libraryEntries" | "contentType" | "exactFrames" | "purpose" | "factual">>;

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
  // A single still image: "single-frame", "one frame", "a still", "exactly 1 frame", "poster", "wallpaper".
  const frames = /\bexactly (\d+) frames?\b|\b(\d+)[- ]frames? (?:long|production|sequence)\b/.exec(text);
  if (has(text, /\b(single|one|1)[- ]frame\b|\bstill (?:image|frame|illustration|artwork)\b|\ba still\b|\b(?:poster|wallpaper)\b/)) out.exactFrames = 1;
  else if (frames) out.exactFrames = Number(frames[1] ?? frames[2]);
  if (out.exactFrames === 1) {
    out.productionMode = "timeline"; out.targetSeconds = undefined;
    if (out.narration === undefined) out.narration = false;
    if (out.music === undefined) out.music = false;
    out.subtitles = false;
  }
  // Purpose: artwork without teaching language is artistic; story/animation without it is entertainment.
  const teaching = has(text, /\b(explain\w*|teach\w*|learn\w*|lesson|educational|students?|learners?|how (?:\w+ ){0,4}works?|why (?:does|do|is|are)|curriculum|class(?:room)?|flow)\b/);
  const art = has(text, /\b(artwork|illustration|painting|art piece|poster|wallpaper|beautiful|landscape|portrait of|concept art|mood piece|still life)\b/);
  const story = has(text, /\b(anime|animation|animated short|story|episode|character|cartoon|short film)\b/);
  if (!teaching && art) { out.purpose = "artistic"; out.factual = false; }
  else if (!teaching && story) { out.purpose = "entertainment"; out.factual = false; }
  else if (teaching) out.purpose = "educational";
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
  if (merged.exactFrames === 1) {
    // A still is one frame: no timeline, audio or subtitles unless explicitly requested.
    merged.productionMode = explicit.productionMode && explicit.productionMode !== "timeline" ? explicit.productionMode : "timeline";
    merged.targetSeconds = null;
    if (explicit.narration === undefined) merged.narration = false;
    if (explicit.music === undefined) merged.music = false;
    merged.subtitles = false;
    merged.exploration = false;
  }
  if (merged.exactFrames && merged.exactFrames > 1) merged.targetSeconds = merged.exactFrames / 30;
  if (merged.productionMode !== "interactive" && merged.targetSeconds === null && !merged.exactFrames) merged.targetSeconds = 90;
  if (merged.purpose !== "educational" && explicit.libraryEntries === undefined && merged.contentType !== "flow") merged.libraryEntries = false;
  if (merged.contentType !== "flow") merged.exploration = false;
  return merged;
}

/** A deterministic fallback when the model cannot be asked (or fails): explicit fields plus safe defaults. */
export function defaultRequirements(request: string, explicit: ExplicitRequirements, audience = "curious learners aged 14+"): Requirements {
  return resolveRequirements({ purpose: "educational", factual: true, exactFrames: null, contentType: "production", productionMode: "timeline", interaction: "",
    narration: true, music: true, subtitles: true, targetSeconds: 90, orientation: "landscape", language: "en", audience, exploration: false, libraryEntries: false,
    deliverables: [], exclusions: [], constraints: [request.slice(0, 300)], delegated: [] }, explicit);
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
  const totalFrames = production.scenes.reduce((n, scene) => n + scene.durationInFrames, 0);
  if (req.exactFrames) push("frames", totalFrames === req.exactFrames, `${totalFrames} frame(s); required exactly ${req.exactFrames}.`);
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
  const responsive = production.settings.responsive;
  // A responsive production takes the shape of its surface, so it meets either orientation it spans.
  const spans = !!responsive && responsive.minAspect < 1 && responsive.maxAspect > 1;
  push("orientation", spans || (req.orientation === "portrait") === portrait,
    `${production.settings.width}×${production.settings.height}${spans ? `, responsive ${responsive!.minAspect}–${responsive!.maxAspect}` : ""}; required ${req.orientation}.`);
  const languages = new Set(narration.flatMap(({ clip }) => clip.source.type === "narration" ? [clip.source.language] : []));
  if (languages.size) push("language", [...languages].every((l) => l === req.language), `Narration language: ${[...languages].join(", ")}; required ${req.language}.`);
  if (req.productionMode !== "interactive" && req.targetSeconds && !req.exactFrames) {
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
    `Purpose: ${req.purpose}${req.factual ? " (factual claims must be accurate)" : ""}.`,
    `Content: ${req.contentType}; mode: ${req.productionMode}${req.productionMode !== "timeline" ? ` (interaction: ${req.interaction || "to design"})` : ""}` +
      (req.exactFrames === 1 ? "; a SINGLE STILL IMAGE (exactly 1 frame)" : req.exactFrames ? `; exactly ${req.exactFrames} frames` : "") + ".",
    `Audio: narration ${req.narration ? "yes" : "NO"}, music ${req.music ? "yes" : "NO"}, subtitles ${req.subtitles ? "yes" : "NO"}.`,
    `${req.targetSeconds ? `About ${req.targetSeconds} s, ` : ""}${req.orientation}, language ${req.language}, audience ${req.audience}.`,
    req.exclusions.length ? `Excluded: ${req.exclusions.join("; ")}.` : "",
    req.constraints.length ? `Mandatory (from the request): ${req.constraints.join("; ")}.` : "",
    req.delegated.length ? `Left to your creative judgment: ${req.delegated.join("; ")}.` : "",
  ].filter(Boolean).join("\n");
}
