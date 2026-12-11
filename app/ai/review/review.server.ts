// Independent critical review of a production. The reviewer runs in a fresh model context: it never
// sees the authoring conversation, the author's intentions or who made the work, only the production
// itself and rendered evidence. That separation reduces self-evaluation bias, and the same rubric is
// used for the AI's own work and for reference productions so comparisons are consistent.
//
// Every dimension states the basis of its judgement: observed (seen in rendered frames or
// interaction states), inferred (from source, narration text, structure) or unverified (no evidence).
// Without images, visual dimensions are never presented as verified.
import { z } from "zod";
import type { ModelGateway } from "../gateway";
import type { FrameRenderer } from "../tools/registry";
import type { ContentPart } from "../types";
import type { Production } from "../../production";

export const REVIEW_DIMENSIONS = ["scientificAccuracy", "conceptualDepth", "narrativeQuality", "artisticDirection", "cinematicExecution",
  "interactiveExperience", "technicalCorrectness", "accessibility", "performance", "originality", "overallExperience"] as const;
export type ReviewDimension = typeof REVIEW_DIMENSIONS[number];

const dimension = z.object({
  score: z.number().min(0).max(10).nullable().describe("null when there is no evidence to judge, or the dimension does not apply"),
  basis: z.enum(["observed", "inferred", "unverified", "not-applicable"]),
  rationale: z.string().max(900),
});
export const reviewSchema = z.object({
  summary: z.string().max(1500),
  dimensions: z.object(Object.fromEntries(REVIEW_DIMENSIONS.map((d) => [d, dimension])) as Record<ReviewDimension, typeof dimension>),
  strengths: z.array(z.string().max(400)).max(8),
  weaknesses: z.array(z.object({ issue: z.string().max(400), where: z.string().max(160).optional(), consequence: z.string().max(400),
    recommendation: z.string().max(500), basis: z.enum(["observed", "inferred"]) })).max(12),
  limitations: z.array(z.string().max(300)).max(6),
});
export type Review = z.infer<typeof reviewSchema>;

export const REVIEW_RUBRIC = `You are an independent critic of scientific knowledge experiences on Wisnip — cinematic Summaries (4:5, ≤150 s, narrated),
free-form interactive Explorations, Journeys and Library entries. Wisnip values understanding, curiosity and discovery over curriculum coverage;
accessibility must not cost intellectual depth.

Judge only what is in front of you. You do not know who made this work; do not be generous or harsh because of its origin.
Scores 0–10: 0–2 broken or wrong · 3–4 poor · 5–6 adequate but generic, a learner would not remember it · 7–8 strong, purposeful, minor issues ·
9–10 exceptional, reference quality. Do not reward quantity (scenes, experiments, effects, resources) — reward what they achieve.
Do not penalise a deliberate artistic choice merely because it departs from common practice; judge whether it works.

Dimensions:
- scientificAccuracy: claims, numbers, units, equations, approximations stated as such; misconceptions avoided.
- conceptualDepth: does it reveal why, connect ideas, leave lasting understanding beyond the facts?
- narrativeQuality: anchor, curiosity, tension, revelation, progression, resolution; narration that is precise and human.
- artisticDirection: a coherent, distinctive visual identity that serves the idea (composition, colour meaning, typography, light).
- cinematicExecution: framing, camera and motion choreography, continuity across scenes, timing with narration, meaningful (not dead) silence.
- interactiveExperience: for interactive work — do interactions reveal something worth understanding, with honest models, units, assumptions and feedback?
  For a non-interactive Summary use basis "not-applicable" and score null.
- technicalCorrectness: renders without errors, blank frames, clipping, broken layout or timing problems.
- accessibility: readable typography at the rendered size, contrast, labelled controls, comprehensible without sound where relevant.
- performance: likely cost on ordinary phones (from the technique summary and runtime measurements); say inferred unless measured.
- originality: is the idea and its expression fresh rather than a template?
- overallExperience: the knowledge experience as a whole.

For every dimension give basis: "observed" only if you saw it in the images provided; "inferred" when judged from source, narration or structure;
"unverified" when there is no evidence. Visual dimensions without images are "unverified" or "inferred", never "observed".
Weaknesses must be specific (where), explain the consequence for the learner, and recommend a meaningful improvement.
List the limitations of this review (what you could not see or test).`;

/** Strings a learner reads in interactive code: JSX text, labels and titles (bounded). */
function visibleStrings(code: string): string[] {
  const found = new Set<string>();
  for (const match of code.matchAll(/>\s*([^<>{}\n]{3,140}?)\s*</g)) found.add(match[1].trim());
  for (const match of code.matchAll(/\b(?:label|title|aria-label|placeholder|caption|heading|unit|description)\s*[:=]\s*["'`]([^"'`\n]{2,160})["'`]/g)) found.add(match[1].trim());
  return [...found].filter((s) => /[a-z]{2}/i.test(s)).slice(0, 80);
}

const techniques = (code: string) => [["three.js", /\bTHREE\.|from ["']three["']/], ["GLSL shader", /gl_FragColor|ShaderMaterial|fragmentShader/],
  ["Canvas 2D", /getContext\(["']2d["']\)/], ["WebGL", /getContext\(["']webgl2?["']\)/], ["SVG", /<svg\b/], ["simulation loop", /requestAnimationFrame|useFrame/],
  ["Library links", /data-library-id/]].filter(([, re]) => (re as RegExp).test(code)).map(([name]) => name as string);

/** A compact, source-faithful description of a production for the reviewer (no authoring context). */
export function productionDigest(production: Production) {
  const fps = production.settings.fps;
  const props = production.properties ?? {};
  const pick = (key: string) => props[key] === undefined ? undefined : JSON.stringify(props[key]).slice(0, 1500);
  return {
    title: production.title, description: production.description.slice(0, 1200),
    format: { mode: production.settings.mode, size: `${production.settings.width}×${production.settings.height}`, fps,
      totalSeconds: +(production.scenes.reduce((n, s) => n + s.durationInFrames, 0) / fps).toFixed(1), scenes: production.scenes.length },
    declared: { visualIdentity: pick("visualIdentity"), scientificNotes: pick("scientificNotes"), creativeDirection: pick("creativeDirection") },
    scenes: production.scenes.map((scene, index) => {
      const code = [scene.code?.source ?? "", ...scene.visuals.map((v) => v.code?.source ?? "")].join("\n");
      const cues = scene.subtitles.flatMap((t) => t.cues);
      return { index: index + 1, name: scene.name, seconds: +(scene.durationInFrames / fps).toFixed(1),
        narration: scene.audio.filter((a) => a.source.type === "narration").map((a) => ({ at: +(a.startFrame / fps).toFixed(1),
          text: a.source.type === "narration" ? a.source.text : "" })),
        sound: [...new Set(scene.audio.filter((a) => a.source.type !== "narration").map((a) => a.category))],
        subtitles: cues.length ? { cues: cues.length, longestCueChars: Math.max(...cues.map((c) => c.text.length)) } : null,
        code: { characters: code.length, techniques: techniques(code), sharedWithOtherScenes: production.scenes.some((other, j) => j !== index && other.code?.source && other.code.source === scene.code?.source) },
        learnerText: production.settings.mode === "timeline" ? undefined : visibleStrings(code) };
    }),
  };
}

export type ReviewEvidence = { images: { label: string; dataUrl: string }[]; errors: string[]; notes: string[] };

/** Renders the evidence a reviewer needs: frames across the timeline, or desktop and mobile states of an interactive work. */
export async function gatherEvidence(render: FrameRenderer | undefined, production: Production, signal: AbortSignal,
  actions?: NonNullable<Parameters<FrameRenderer>[0]["actions"]>): Promise<ReviewEvidence> {
  if (!render) return { images: [], errors: [], notes: ["No render worker is configured: nothing was rendered, so visual dimensions cannot be observed."] };
  const evidence: ReviewEvidence = { images: [], errors: [], notes: [] };
  try {
    if (production.settings.mode === "timeline") {
      // Roughly the public playback width on a phone, so typography is judged at its real size.
      const sheet = await render({ production, signal, plan: "scenes", perScene: 3, width: 432, analyze: true, contactSheet: { columns: 3 }, maxFrames: 24 });
      evidence.errors.push(...sheet.errors);
      if (sheet.contactSheet) evidence.images.push({ label: `Contact sheet: 3 frames per scene at 432 px wide (phone playback size), frames ${sheet.frames.map((f) => f.frame).join(", ")}`, dataUrl: sheet.contactSheet });
      const transitions = await render({ production, signal, plan: "transitions", width: 432, analyze: true, contactSheet: { columns: 4 }, maxFrames: 12 });
      evidence.errors.push(...transitions.errors);
      if (transitions.contactSheet) evidence.images.push({ label: "Contact sheet: frames either side of each scene boundary (transitions)", dataUrl: transitions.contactSheet });
      for (const f of sheet.frames.filter((f) => f.stats && f.stats.verdict !== "ok").slice(0, 2)) evidence.notes.push(`Objective check: frame ${f.frame} is ${f.stats!.verdict}.`);
    } else {
      for (const viewport of ["desktop", "mobile"] as const) {
        const shot = await render({ production, signal, frames: [0], viewport, analyze: true });
        evidence.errors.push(...shot.errors);
        if (shot.frames[0]) evidence.images.push({ label: `Initial state, ${viewport} viewport`, dataUrl: shot.frames[0].dataUrl });
      }
      if (actions?.length) {
        const after = await render({ production, signal, frames: [0], viewport: "desktop", actions, analyze: true });
        evidence.errors.push(...after.errors);
        if (after.frames[0]) evidence.images.push({ label: `After interaction (${actions.map((a) => a.type).join(", ")}), desktop`, dataUrl: after.frames[0].dataUrl });
      } else evidence.notes.push("No interaction steps were given, so only initial states were seen; interactive behaviour is inferred from source.");
    }
  } catch (error) {
    if (signal.aborted) throw error;
    evidence.notes.push("Rendering failed: " + (error instanceof Error ? error.message.slice(0, 300) : String(error)));
  }
  evidence.errors = [...new Set(evidence.errors)].slice(0, 12);
  return evidence;
}

export async function reviewProduction(gateway: ModelGateway, production: Production, evidence: ReviewEvidence, signal: AbortSignal,
  options: { focus?: string } = {}): Promise<{ review: Review; model: string; sawImages: boolean }> {
  const vision = evidence.images.length > 0 && (await gateway.candidates({ chat: true, vision: true })).length > 0;
  const facts = [
    "PRODUCTION (source-derived digest):\n" + JSON.stringify(productionDigest(production), null, 1).slice(0, 40_000),
    "RENDER EVIDENCE: " + (evidence.errors.length ? "runtime errors: " + evidence.errors.join(" | ") : "no runtime errors reported") +
      (evidence.notes.length ? "\nNotes: " + evidence.notes.join(" ") : ""),
    vision ? `${evidence.images.length} rendered image(s) follow.` : evidence.images.length
      ? "Rendered images exist but no vision-capable model is available: treat every visual judgement as unverified."
      : "No rendered images are available: treat every visual judgement as unverified.",
    options.focus ? "The requester asks you to pay particular attention to: " + options.focus.slice(0, 500) : "",
  ].filter(Boolean).join("\n\n");
  const content: ContentPart[] = [{ type: "text", text: facts }];
  if (vision) for (const image of evidence.images.slice(0, 4)) content.push({ type: "text", text: image.label }, { type: "image", url: image.dataUrl, detail: "high" });
  const { value, model } = await gateway.structured({ purpose: "review.independent", name: "production_review", schema: reviewSchema,
    requirements: { role: "evaluation", ...(vision ? { vision: true } : {}) }, maxTokens: 8000, signal,
    messages: [{ role: "system", content: REVIEW_RUBRIC }, { role: "user", content: vision ? content : facts }] });
  // Enforce the evidence rule regardless of what the model claims.
  const sawImages = vision;
  if (!sawImages) for (const key of REVIEW_DIMENSIONS) if (value.dimensions[key].basis === "observed") value.dimensions[key].basis = "inferred";
  if (!sawImages && !value.limitations.some((l) => /image|visual|render/i.test(l)))
    value.limitations.push("No rendered images were inspected: visual quality was not verified.");
  return { review: value, model, sawImages };
}

/** Mean of the scored dimensions, for comparison only; the evidence matters more than the number. */
export function overallScore(review: Review): number | null {
  const scores = REVIEW_DIMENSIONS.map((d) => review.dimensions[d]).filter((d) => d.score !== null && d.basis !== "not-applicable").map((d) => d.score!);
  return scores.length ? +(scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1) : null;
}
