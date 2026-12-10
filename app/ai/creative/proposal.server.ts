// Create mode proposals. A production change the model wants to make is first run as a dry run:
// the tool's own mutation is fully validated (schema, code compilation, runtime lint, resources)
// without saving, and the administrator reviews a readable diff before anything is written. An
// invalid change goes straight back to the model and never reaches review or the draft.
import type { Production, ProductionScene, VisualElement } from "../../production";
import { loadWorkingProduction, saveProduction } from "../../production/service.server";
import { compactDiff, lineDiff } from "../../lib/diff";
import { proposeReference } from "./references.server";
import type { ToolContext, ToolDefinition } from "../tools/registry";

/** Draft tools whose only write is mutateProduction, so a dry run has no side effects. */
const DRY_RUN_TOOLS = new Set(["update_scene", "add_scene", "update_layer", "add_layer", "set_scene_narration", "set_scene_subtitles",
  "set_scene_score", "update_audio_clip", "update_subtitle_cue", "set_production_settings", "reorder_scenes", "patch_source",
  "set_creative_direction", "sync_narration_timing"]);

export type Proposal = { ok: true; preview: string } | { ok: false; problem: string };

const json = (value: unknown) => JSON.stringify(value ?? null);
const seconds = (frames: number, fps: number) => (frames / fps).toFixed(1) + " s";

function codeDiff(label: string, before: string | undefined, after: string | undefined, out: string[]) {
  if ((before ?? "") === (after ?? "")) return;
  if (!before) { out.push(`${label}: new code (${(after ?? "").split("\n").length} lines)`); }
  else if (!after) { out.push(`${label}: code removed`); return; }
  else out.push(`${label}: code changed`);
  const lines = compactDiff(lineDiff(before ?? "", after ?? ""), 2);
  const rendered = lines.map((l) => l.kind === "skip" ? `    … ${l.count} unchanged line(s)` : (l.kind === "add" ? "  + " : l.kind === "remove" ? "  - " : "    ") + l.text);
  out.push(...rendered.slice(0, 160), ...(rendered.length > 160 ? [`    … ${rendered.length - 160} more diff line(s)`] : []));
}

function layerChanges(path: string, before: VisualElement[], after: VisualElement[], out: string[]) {
  const old = new Map(before.map((l) => [l.id, l]));
  for (const layer of after) {
    const previous = old.get(layer.id);
    const label = `${path} › layer "${layer.name}"`;
    if (!previous) { out.push(`+ ${label} added` + (layer.properties.importance ? ` (importance: ${String(layer.properties.importance)})` : "")); codeDiff(label, undefined, layer.code?.source, out); continue; }
    old.delete(layer.id);
    if (previous.name !== layer.name) out.push(`${label}: renamed from "${previous.name}"`);
    if (previous.enabled !== layer.enabled) out.push(`${label}: ${layer.enabled ? "enabled" : "disabled"}`);
    if (previous.startFrame !== layer.startFrame || previous.durationInFrames !== layer.durationInFrames) out.push(`${label}: timing changed`);
    if (json(previous.properties) !== json(layer.properties)) out.push(`${label}: properties ${json(layer.properties).slice(0, 400)}`);
    if (previous.resourceRefId !== layer.resourceRefId) out.push(`${label}: resource ${previous.resourceRefId ?? "none"} → ${layer.resourceRefId ?? "none"}`);
    codeDiff(label, previous.code?.source, layer.code?.source, out);
    layerChanges(label, previous.children, layer.children, out);
  }
  for (const removed of old.values()) out.push(`- ${path} › layer "${removed.name}" removed`);
}

function sceneChanges(label: string, before: ProductionScene, after: ProductionScene, fps: number, out: string[]) {
  if (before.name !== after.name) out.push(`${label}: renamed from "${before.name}"`);
  if (before.durationInFrames !== after.durationInFrames) out.push(`${label}: duration ${seconds(before.durationInFrames, fps)} → ${seconds(after.durationInFrames, fps)}`);
  if (json(before.properties) !== json(after.properties)) out.push(`${label}: properties ${json(after.properties).slice(0, 400)}`);
  codeDiff(label, before.code?.source, after.code?.source, out);
  layerChanges(label, before.visuals, after.visuals, out);
  if (json(before.audio) !== json(after.audio)) {
    for (const clip of after.audio) {
      const previous = before.audio.find((c) => c.id === clip.id);
      if (previous && json(previous) === json(clip)) continue;
      const text = clip.source.type === "narration" ? `: “${clip.source.text.slice(0, 600)}”` : "";
      out.push(`${label}: ${previous ? "changed" : "new"} ${clip.category} clip "${clip.name}" at ${seconds(clip.startFrame, fps)}${text}`);
    }
    for (const clip of before.audio) if (!after.audio.some((c) => c.id === clip.id)) out.push(`${label}: removed ${clip.category} clip "${clip.name}"`);
  }
  if (json(before.subtitles) !== json(after.subtitles))
    out.push(`${label}: subtitles ` + after.subtitles.map((t) => `${t.language} (${t.cues.length} cues)`).join(", "));
}

/** A readable description of what a change does to a production. */
export function describeProductionChange(before: Production, after: Production): string {
  const out: string[] = [];
  const fps = after.settings.fps;
  if (before.title !== after.title) out.push(`Title: "${before.title}" → "${after.title}"`);
  if (before.description !== after.description) out.push(`Description: ${after.description.slice(0, 400)}`);
  if (json(before.settings) !== json(after.settings)) out.push(`Settings: ${json(before.settings)} → ${json(after.settings)}`);
  if (json(before.properties) !== json(after.properties)) out.push(`Production properties (creative direction): ${JSON.stringify(after.properties, null, 2).slice(0, 3000)}`);
  const order = (p: Production) => p.scenes.map((s) => s.id).filter((id) => before.scenes.some((s) => s.id === id) && after.scenes.some((s) => s.id === id)).join();
  if (order(before) !== order(after)) out.push("Scene order: " + after.scenes.map((s, i) => `${i + 1}. ${s.name}`).join(", "));
  after.scenes.forEach((scene, index) => {
    const label = `Scene ${index + 1} "${scene.name}"`;
    const previous = before.scenes.find((s) => s.id === scene.id);
    if (!previous) { out.push(`+ ${label} added (${seconds(scene.durationInFrames, fps)})`); codeDiff(label, undefined, scene.code?.source, out); layerChanges(label, [], scene.visuals, out); return; }
    sceneChanges(label, previous, scene, fps, out);
  });
  for (const scene of before.scenes) if (!after.scenes.some((s) => s.id === scene.id)) out.push(`- Scene "${scene.name}" removed`);
  const untouched = after.scenes.filter((scene) => { const p = before.scenes.find((s) => s.id === scene.id); return p && json(p) === json(scene); }).length;
  if (untouched) out.push(`(${untouched} other scene(s) unchanged)`);
  return out.join("\n") || "No effective change.";
}

/** Validates a proposed change without saving it and describes it for review. */
export async function prepareProposal(tool: ToolDefinition, input: unknown, ctx: ToolContext): Promise<Proposal> {
  if (!DRY_RUN_TOOLS.has(tool.name)) {
    const preview = tool.preview ? await tool.preview(input, ctx) : input;
    return { ok: true, preview: `Proposed ${tool.name}:\n` + (typeof preview === "string" ? preview : JSON.stringify(preview, null, 2)).slice(0, 20_000) };
  }
  const dryRun: NonNullable<ToolContext["dryRun"]> = [];
  let result;
  try { result = await tool.run(input, { ...ctx, dryRun }); }
  catch (error) { return { ok: false, problem: error instanceof Error ? error.message.slice(0, 2000) : String(error) }; }
  if (!result.ok) return { ok: false, problem: result.summary };
  if (!dryRun.length) return { ok: false, problem: "The change has no effect on the production." };
  const { after } = dryRun[dryRun.length - 1];
  const description = describeProductionChange(dryRun[0].before, after);
  return { ok: true, preview: `Proposed change to "${after.title}" (validated; nothing saved until you approve):\n\n` + description };
}

/** Before the first approved change of a job to a production, keep the current draft as a revision so it can be restored. */
export async function checkpointBeforeChange(ctx: ToolContext, productionId: string) {
  const key = `checkpoint:${productionId}`;
  if (await ctx.store.getArtifact(ctx.jobId, "production-draft", key)) return;
  const working = await loadWorkingProduction(ctx.db, productionId);
  if (!working) return;
  const saved = await saveProduction(ctx.db, working.production, working.version, { label: "Before AI change", kind: "checkpoint",
    description: `Automatic checkpoint before an approved Create-mode change (job ${ctx.jobId}).` });
  await ctx.store.putArtifact(ctx.jobId, "production-draft", key, { revision: saved.revision ?? null });
}

/** A rejection with a note is a human correction: kept as a candidate for the Creative Standards registry. */
export async function recordRejection(ctx: ToolContext, tool: string, input: unknown, note: string) {
  const productionId = typeof (input as { productionId?: unknown })?.productionId === "string" ? (input as { productionId: string }).productionId : undefined;
  const sceneId = typeof (input as { sceneId?: unknown })?.sceneId === "string" ? (input as { sceneId: string }).sceneId : undefined;
  await proposeReference(ctx.db, { kind: "feedback", origin: "human", title: `Rejected ${tool}: ${note.slice(0, 120)}`, summary: note.slice(0, 2000),
    productionId, sceneId, content: { tool }, decisionNote: note.slice(0, 2000) });
}
