// With/without evaluation of a skill on a real task. The same model answers the same task twice,
// once with the skill's instructions and once without. Code tasks are scored objectively (sandbox
// check and runtime lint); other tasks by a blind judge that sees the two answers in random order
// with fixed anchors. Results are stored in ai_skill_evaluations for the administrator.
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { ModelGateway } from "../gateway";
import { extractCode } from "../pipeline/production-graph.server";
import { checkSceneCode, lintSceneRuntime, SCENE_CODE_CONTRACT } from "../tools/scene-code.server";
import { renderSkill, type ResolvedSkill } from "./catalog";

export type SkillTrial = { score: number | null; problems: string[]; latencyMs: number; model: string; excerpt: string };
export type SkillEvaluation = { skill: string; version: string; task: string; kind: "code" | "text"; model: string; with: SkillTrial; without: SkillTrial; verdict: string };

const judgeSchema = z.object({ a: z.number().min(0).max(10), b: z.number().min(0).max(10), reasons: z.string().max(1200) });

export function taskKind(skill: ResolvedSkill): "code" | "text" {
  return skill.meta.stages.some((stage) => stage === "program" || stage === "correct") ? "code" : "text";
}

function scoreCode(content: string): { score: number; problems: string[] } {
  const source = extractCode(content);
  if (!source) return { score: 0, problems: ["No code block."] };
  const check = checkSceneCode({ language: "jsx", source });
  if (!check.ok) return { score: 2, problems: check.errors };
  const lint = lintSceneRuntime(source);
  return { score: lint.length ? Math.max(4, 8 - 2 * lint.length) : 9, problems: lint };
}

export async function evaluateSkill(gateway: ModelGateway, skill: ResolvedSkill, task: string, options: { signal?: AbortSignal; preferred?: string | null } = {}): Promise<SkillEvaluation> {
  const kind = taskKind(skill);
  const system = kind === "code" ? `${SCENE_CODE_CONTRACT}\nReply with one \`\`\`jsx code block and nothing else.` : "You are an expert assistant for Wisnip's learning studio. Be precise.";
  let withTrialModel: string | null = null;
  const run = async (withSkill: boolean): Promise<SkillTrial & { content: string }> => {
    const started = Date.now();
    const result = await gateway.complete({ purpose: "skills.evaluate", requirements: { role: kind === "code" ? "coding" : "reasoning" },
      preferred: withSkill ? options.preferred : withTrialModel ?? options.preferred,
      messages: [{ role: "system", content: system + (withSkill ? "\n\n" + renderSkill(skill) : "") }, { role: "user", content: task }],
      maxTokens: 8000, temperature: 0.2, stream: true, continuation: true, signal: options.signal });
    const scored = kind === "code" ? scoreCode(result.content) : { score: null, problems: [] };
    return { ...scored, latencyMs: Date.now() - started, model: result.model, excerpt: result.content.slice(0, 1500), content: result.content };
  };
  const withTrial = await run(true);
  withTrialModel = withTrial.model;
  // Prefer the same model for both runs, so the comparison isolates the skill.
  const withoutTrial = await run(false);
  if (kind === "text") {
    const flip = Math.random() < 0.5;
    const [a, b] = flip ? [withoutTrial, withTrial] : [withTrial, withoutTrial];
    const judged = await gateway.structured({ purpose: "skills.judge", name: "judgement", schema: judgeSchema, signal: options.signal,
      requirements: { role: "evaluation" }, maxTokens: 1500,
      messages: [{ role: "user", content: `Task:\n${task}\n\nScore each answer 0–10 for correctness, specificity to the task and usefulness ` +
        `(0–2 wrong, 3–4 poor, 5–6 adequate, 7–8 strong, 9–10 exceptional). Judge only the content.\n\nAnswer A:\n${a.content.slice(0, 12_000)}\n\nAnswer B:\n${b.content.slice(0, 12_000)}` }] });
    const [scoreWith, scoreWithout] = flip ? [judged.value.b, judged.value.a] : [judged.value.a, judged.value.b];
    withTrial.score = scoreWith; withoutTrial.score = scoreWithout;
    withTrial.problems = withoutTrial.problems = [judged.value.reasons.slice(0, 600)];
  }
  const delta = (withTrial.score ?? 0) - (withoutTrial.score ?? 0);
  const verdict = delta > 0.5 ? `The skill helped (+${delta.toFixed(1)}).` : delta < -0.5 ? `The skill made it worse (${delta.toFixed(1)}).` : "No measurable difference.";
  const strip = ({ content: _content, ...trial }: SkillTrial & { content: string }) => trial;
  return { skill: skill.slug, version: skill.meta.version, task: task.slice(0, 200), kind, model: withTrial.model, with: strip(withTrial), without: strip(withoutTrial), verdict };
}

export async function saveSkillEvaluation(db: SupabaseClient, evaluation: SkillEvaluation) {
  const { error } = await db.from("ai_skill_evaluations").insert({ skill_slug: evaluation.skill, version: evaluation.version, task: evaluation.task,
    model: evaluation.model, with_skill: { ...evaluation.with, verdict: evaluation.verdict, kind: evaluation.kind }, without_skill: evaluation.without });
  if (error) throw new Error(error.message);
}
