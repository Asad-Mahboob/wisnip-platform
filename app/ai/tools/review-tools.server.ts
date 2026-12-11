// review_production: an independent critical review in a fresh model context (see review.server.ts),
// optionally side by side with reference productions under the same rubric.
import { z } from "zod";
import { loadProductionRevision, loadWorkingProduction } from "../../production/service.server";
import type { Production } from "../../production";
import { gatherEvidence, overallScore, REVIEW_DIMENSIONS, reviewProduction, type Review } from "../review/review.server";
import { defineTool, type ToolContext } from "./registry";

const uuid = z.uuid();
const action = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("click"), selector: z.string().max(200) }),
  z.strictObject({ type: z.literal("fill"), selector: z.string().max(200), value: z.string().max(200) }),
  z.strictObject({ type: z.literal("press"), selector: z.string().max(200), key: z.string().max(40) }),
  z.strictObject({ type: z.literal("wait"), ms: z.int().min(0).max(5000) })]);

async function load(ctx: ToolContext, id: string, published: boolean): Promise<{ production: Production; label: string } | null> {
  const working = await loadWorkingProduction(ctx.db, id);
  if (!working) return null;
  if (published && working.publishedRevision) {
    const revision = await loadProductionRevision(ctx.db, id, working.publishedRevision);
    if (revision) return { production: revision, label: "published revision" };
  }
  return { production: working.production, label: "working draft" };
}

function compact(review: Review) {
  return { summary: review.summary, overall: overallScore(review),
    scores: Object.fromEntries(REVIEW_DIMENSIONS.map((d) => [d, `${review.dimensions[d].score ?? "–"} (${review.dimensions[d].basis})`])),
    dimensions: review.dimensions, strengths: review.strengths, weaknesses: review.weaknesses, limitations: review.limitations };
}

export const reviewTools = [
  defineTool({
    name: "review_production", risk: "read", capability: "ai.use",
    description: "Independent critical review by a separate reviewer that does not see this conversation or know who made the work: renders evidence " +
      "(frames across scenes and transitions at phone playback size, or desktop and mobile states of an interactive work, plus optional interaction steps) " +
      "and scores eleven dimensions — scientific accuracy, conceptual depth, narrative, artistic direction, cinematic execution, interactive experience, " +
      "technical correctness, accessibility, performance, originality, overall — each marked observed, inferred or unverified, with specific weaknesses, " +
      "consequences and recommendations. Use compareWith to review reference productions under the same rubric. Slow (minutes): use it at milestones, not every edit.",
    input: z.strictObject({ productionId: uuid, published: z.boolean().default(false).describe("Review the published revision instead of the working draft"),
      focus: z.string().max(500).optional(), actions: z.array(action).max(12).optional().describe("Interaction steps to test an interactive production"),
      compareWith: z.array(z.strictObject({ productionId: uuid, published: z.boolean().default(true) })).max(3).optional() }),
    async run(input, ctx) {
      if (!ctx.gateway) return { ok: false, summary: "No model gateway is available for an independent review." };
      const targets = [{ productionId: input.productionId, published: input.published, actions: input.actions }, ...(input.compareWith ?? []).map((c) => ({ ...c, actions: undefined }))];
      const reviews = [];
      for (const [index, target] of targets.entries()) {
        ctx.signal.throwIfAborted();
        const loaded = await load(ctx, target.productionId, target.published);
        if (!loaded) return { ok: false, summary: `Production ${target.productionId} not found.` };
        ctx.emit({ type: "progress", completed: index, total: targets.length, label: `Reviewing “${loaded.production.title}”` });
        const evidence = await gatherEvidence(ctx.render, loaded.production, ctx.signal, target.actions);
        if (index === 0 && evidence.images.length) ctx.emit({ type: "frames", images: evidence.images.slice(0, 3).map((image, i) => ({ frame: i, dataUrl: image.dataUrl })) });
        const { review, model, sawImages } = await reviewProduction(ctx.gateway, loaded.production, evidence, ctx.signal, { focus: index === 0 ? input.focus : undefined });
        reviews.push({ productionId: target.productionId, title: loaded.production.title, reviewed: loaded.label, reviewer: model,
          evidence: { images: sawImages ? evidence.images.map((i) => i.label) : [], runtimeErrors: evidence.errors, notes: evidence.notes }, ...compact(review) });
      }
      const main = reviews[0];
      const verified = main.evidence.images.length > 0;
      return { ok: true, summary: `Independent review of “${main.title}” by ${main.reviewer}: overall ${main.overall ?? "unscored"}` +
        (verified ? ` from ${main.evidence.images.length} rendered image(s).` : " — visual quality NOT verified (no images were inspected).") +
        (reviews.length > 1 ? " Compared with: " + reviews.slice(1).map((r) => `“${r.title}” ${r.overall ?? "unscored"}`).join(", ") + "." : ""),
        data: reviews.length > 1 ? { reviews } : main };
    },
  }),
];
