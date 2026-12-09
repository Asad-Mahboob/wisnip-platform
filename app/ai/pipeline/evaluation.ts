// Production evaluation: four dimensions scored 0–10 against fixed anchors, blocking conditions
// from objective evidence, and "unverified" (null) wherever the evidence needed to judge a
// dimension does not exist — never an invented score. Comparison supports regression protection
// (the best verified revision is kept).
import { z } from "zod";

const dimension = z.object({
  score: z.number().min(0).max(10).nullable().describe("null when the evidence needed to judge this dimension is missing"),
  rationale: z.string().max(900),
});
export const evaluationSchema = z.object({
  summary: z.string().max(1500),
  dimensions: z.object({ conceptual: dimension, technical: dimension, artistic: dimension, experiential: dimension }),
  blocking: z.array(z.object({ scene: z.int().min(0).nullable(), issue: z.string().max(400) })).max(20).default([]),
  scenes: z.array(z.object({ index: z.int().min(0), acceptable: z.boolean(), problems: z.array(z.string().max(300)).max(6) })),
});
export type ModelEvaluation = z.infer<typeof evaluationSchema>;
export type Dimension = keyof ModelEvaluation["dimensions"];
export const DIMENSIONS: Dimension[] = ["conceptual", "technical", "artistic", "experiential"];

export const ANCHORS = `Score each dimension 0–10 against these anchors (integers or halves):
0–2 broken or wrong: does not run, blank, factually wrong, or ignores the request.
3–4 poor: runs but confusing, inaccurate in places, visually crude, or fails a stated requirement.
5–6 adequate: correct and working, but generic, static or template-like; a learner would not remember it.
7–8 strong: accurate, purposeful, cinematic or genuinely explorable; minor polish issues only.
9–10 exceptional: reference quality that could be approved as a Creative Standard.
Dimensions:
- conceptual: accuracy, clarity of the idea, misconceptions addressed, structure that builds understanding.
- technical: runs without errors, no blank or broken frames, correct timing/sync, stable interaction, performance.
- artistic: composition, depth, light, colour, typography, motion design, continuity between scenes.
- experiential: does it hold attention, invite exploration, reward the learner; pacing and emotional arc.
Return score null for a dimension you cannot judge from the evidence provided (e.g. artistic without images). Never guess.
List blocking issues: anything that must be fixed before a human should review (errors, blank frames, wrong facts, violated requirements, illegible text).`;

export type Evidence = {
  frames: number;                                     // images the evaluator actually saw
  renderSkipped?: string | null;
  runtimeErrors: string[];
  flaggedFrames: { scene: number | null; verdict: string; frame: number; level?: string; diagnosis?: string }[];  // objective image checks
  codeIssues: { scene: number; issue: string }[];     // placeholder scenes etc.
  requirementViolations: string[];
  interactionVerified?: boolean | null;               // interactive: did captured states differ?
};

export type FinalEvaluation = {
  verdict: "acceptable" | "needs-work" | "blocked" | "unverified";
  summary: string;
  dimensions: Record<Dimension, { score: number | null; rationale: string; verified: boolean }>;
  blocking: { scene: number | null; issue: string; source: "evidence" | "reviewer" }[];
  scenes: ModelEvaluation["scenes"];
  mean: number | null;
  evidence: { frames: number; runtimeErrors: number; flaggedFrames: number };
};

const f_label = (f: { verdict: string; level?: string }) => f.level === "shader-failed" ? "broken (shader failed)"
  : f.verdict === "dark" ? "black" : f.verdict === "near-empty" ? "empty" : f.verdict === "washed-out" ? "blank white" : f.verdict;

/** Combines the reviewer's judgment with objective evidence. Evidence can only lower or nullify scores, never raise them. */
export function finalizeEvaluation(model: ModelEvaluation | null, evidence: Evidence, failure?: string): FinalEvaluation {
  const blocking: FinalEvaluation["blocking"] = [];
  for (const error of evidence.runtimeErrors) blocking.push({ scene: null, issue: "Runtime error: " + error.split("\n")[0].slice(0, 300), source: "evidence" });
  // Black, empty or shader-failed frames are objective failures: no reviewer opinion can outweigh them.
  for (const flagged of evidence.flaggedFrames.filter((f) => f.verdict !== "ok" || f.level === "shader-failed"))
    blocking.push({ scene: flagged.scene, issue: `Frame ${flagged.frame} is ${f_label(flagged)}.` + (flagged.diagnosis ? " " + flagged.diagnosis : ""), source: "evidence" });
  for (const issue of evidence.codeIssues) blocking.push({ scene: issue.scene, issue: issue.issue, source: "evidence" });
  for (const violation of evidence.requirementViolations) blocking.push({ scene: null, issue: "Requirement violated: " + violation, source: "evidence" });
  for (const item of model?.blocking ?? []) blocking.push({ ...item, source: "reviewer" });
  if (evidence.interactionVerified === false) blocking.push({ scene: null, issue: "Interaction had no visible effect in captured states.", source: "evidence" });

  const seen = evidence.frames > 0;
  const dimensions = Object.fromEntries(DIMENSIONS.map((name) => {
    const judged = model?.dimensions[name];
    let score = judged?.score ?? null;
    let rationale = judged?.rationale ?? (failure ? "Evaluation unavailable: " + failure : "Not evaluated.");
    let verified = score !== null;
    if (!seen && (name === "artistic" || name === "experiential")) {
      score = null; verified = false;
      rationale = "Unverified: no rendered frames were available" + (evidence.renderSkipped ? ` (${evidence.renderSkipped})` : "") + ".";
    }
    if (name === "technical") {
      if (!seen && !evidence.runtimeErrors.length) { score = null; verified = false; rationale = "Unverified: the production was not rendered."; }
      const technicalBlocks = blocking.filter((b) => b.source === "evidence" && !b.issue.startsWith("Requirement")).length;
      if (score !== null && technicalBlocks) { score = Math.min(score, 4); rationale += ` Capped at 4: ${technicalBlocks} objective technical problem(s).`; }
      if (evidence.runtimeErrors.length && score === null) { score = 2; verified = true; rationale = "Runtime errors were observed."; }
    }
    return [name, { score, rationale, verified }];
  })) as FinalEvaluation["dimensions"];
  const scores = DIMENSIONS.map((d) => dimensions[d].score).filter((s): s is number => s !== null);
  const mean = scores.length ? Math.round(10 * scores.reduce((a, b) => a + b, 0) / scores.length) / 10 : null;
  const verdict: FinalEvaluation["verdict"] = blocking.length ? "blocked"
    : !seen || scores.length < DIMENSIONS.length ? "unverified"
    : Math.min(...scores) >= 6 ? "acceptable" : "needs-work";
  const scenes = [...(model?.scenes ?? [])];
  for (const block of blocking) if (block.scene !== null) {
    const scene = scenes.find((s) => s.index === block.scene);
    if (scene) { scene.acceptable = false; if (!scene.problems.includes(block.issue)) scene.problems.push(block.issue); }
    else scenes.push({ index: block.scene, acceptable: false, problems: [block.issue] });
  }
  return { verdict, summary: model?.summary ?? (failure ? "Automatic evaluation was unavailable: " + failure : ""), dimensions, blocking, scenes, mean,
    evidence: { frames: evidence.frames, runtimeErrors: evidence.runtimeErrors.length, flaggedFrames: evidence.flaggedFrames.length } };
}

/** Positive when `a` is better than `b`: fewer blocking issues first, then more verified dimensions, then a higher mean. */
export function compareEvaluations(a: FinalEvaluation, b: FinalEvaluation): number {
  // Objective evidence outranks opinion: a revision that renders beats one that crashes, whatever the reviewer listed.
  const crashes = (e: FinalEvaluation) => e.evidence.runtimeErrors + (e.evidence.frames ? 0 : 1);
  if (crashes(a) !== crashes(b)) return crashes(b) - crashes(a);
  const evidence = (e: FinalEvaluation) => e.blocking.filter((x) => x.source === "evidence").length;
  if (evidence(a) !== evidence(b)) return evidence(b) - evidence(a);
  if (a.blocking.length !== b.blocking.length) return b.blocking.length - a.blocking.length;
  const verified = (e: FinalEvaluation) => DIMENSIONS.filter((d) => e.dimensions[d].verified).length;
  if (verified(a) !== verified(b)) return verified(a) - verified(b);
  return (a.mean ?? -1) - (b.mean ?? -1);
}

export function formatEvaluation(e: FinalEvaluation) {
  return DIMENSIONS.map((d) => `${d} ${e.dimensions[d].score ?? "unverified"}`).join(", ") + ` — ${e.verdict}` +
    (e.blocking.length ? ` (${e.blocking.length} blocking)` : "");
}
