// Complete, progressive access to production source code (scene code, visual-layer code and pinned
// code resources) plus targeted, version-aware patching. Source is never silently truncated: every
// page states exactly which lines it contains and how many exist, so omitted code is never mistaken
// for missing code. Patches are exact-match or line-range edits validated before saving.
import { createHash } from "node:crypto";
import { z } from "zod";
import type { CodeModule, Production, VisualElement } from "../../production";
import { loadProductionRevision, loadWorkingProduction, saveProduction } from "../../production/service.server";
import { loadResourceDocument } from "../../resources/service.server";
import { compactDiff, lineDiff } from "../../lib/diff";
import { mutateProduction } from "./production-tools.server";
import { defineTool, type ToolContext } from "./registry";
import { checkSceneCode, lintSceneRuntime } from "./scene-code.server";

const uuid = z.uuid();
const PAGE_CHARS = 40_000;

/** Where a source lives: a scene's code, a visual layer's code or a code resource pinned by the production. */
const target = z.strictObject({
  productionId: uuid,
  sceneId: z.string().max(100).optional().describe("Scene id or name (scene code, or the scene containing layerId)"),
  layerId: z.string().max(100).optional().describe("Visual layer id (layer code)"),
  resourceRefId: z.string().max(100).optional().describe("Production resource reference id (code resource; read-only here)"),
});
type Target = z.infer<typeof target>;

export const sourceHash = (source: string) => createHash("sha256").update(source).digest("hex").slice(0, 16);

function findLayer(elements: VisualElement[], id: string): VisualElement | null {
  for (const element of elements) {
    if (element.id === id) return element;
    const nested = findLayer(element.children, id);
    if (nested) return nested;
  }
  return null;
}

type Located = { label: string; code: CodeModule; editable: boolean; set?: (production: Production, code: CodeModule) => string | void };

async function locate(ctx: ToolContext, production: Production, t: Target): Promise<Located> {
  if (t.resourceRefId) {
    const ref = production.resources.find((r) => r.id === t.resourceRefId || r.resourceId === t.resourceRefId);
    if (!ref) throw new Error(`Resource reference "${t.resourceRefId}" is not used by this production.`);
    const doc = await loadResourceDocument(ctx.db, ref.resourceId, ref.revisionId) as { name?: string; source?: { type?: string; code?: CodeModule } };
    if (doc?.source?.type !== "code" || !doc.source.code) throw new Error("That resource is not a code resource.");
    return { label: `resource "${doc.name ?? ref.resourceId}" revision ${ref.revisionId}`, code: doc.source.code, editable: false };
  }
  if (t.layerId) {
    for (const scene of production.scenes) {
      const layer = findLayer(scene.visuals, t.layerId);
      if (layer) {
        if (!layer.code) throw new Error(`Layer "${layer.name}" has no code (it may reference a resource).`);
        return { label: `layer "${layer.name}" (${layer.id}) in scene "${scene.name}"`, code: layer.code, editable: true,
          set(p, code) { const l = p.scenes.flatMap((s) => [findLayer(s.visuals, t.layerId!)]).find(Boolean); if (!l) return "Layer disappeared."; l.code = code; } };
      }
    }
    throw new Error(`Layer "${t.layerId}" does not exist in this production.`);
  }
  const scene = t.sceneId ? production.scenes.find((s) => s.id === t.sceneId || s.name === t.sceneId) : production.scenes.length === 1 ? production.scenes[0] : undefined;
  if (!scene) throw new Error(t.sceneId ? `Scene "${t.sceneId}" does not exist. Scenes: ${production.scenes.map((s) => `${s.name} (${s.id})`).join(", ")}`
    : "Specify sceneId, layerId or resourceRefId (the production has several scenes).");
  if (!scene.code) throw new Error(`Scene "${scene.name}" has no code; its visuals are in layers: ${scene.visuals.map((l) => l.id).join(", ") || "none"}.`);
  return { label: `scene "${scene.name}" (${scene.id})`, code: scene.code, editable: true,
    set(p, code) { const s = p.scenes.find((x) => x.id === scene.id); if (!s) return "Scene disappeared."; s.code = code; } };
}

async function load(ctx: ToolContext, id: string) {
  const working = await loadWorkingProduction(ctx.db, id);
  if (!working) throw new Error("Production not found or not accessible.");
  return working;
}

const numbered = (lines: string[], from: number) => lines.map((line, i) => `${String(from + i).padStart(5)}| ${line}`).join("\n");

/** Structural landmarks that matter for visual debugging; heuristic, with line numbers. */
export function outline(source: string) {
  const lines = source.split("\n");
  const marks: { line: number; kind: string; text: string }[] = [];
  const rules: [string, RegExp][] = [
    ["import", /^\s*import\s/], ["export", /^\s*export\s+(default\s+)?/], ["function", /^\s*(?:async\s+)?function\s+\w+|^\s*const\s+\w+\s*=\s*(?:async\s*)?\(/],
    ["hook", /\buse(?:Layout)?Effect\s*\(|\buseMemo\s*\(|\buseRef\s*\(|\buseState\s*\(/], ["deps", /^\s*\}\s*,\s*\[[^\]]*\]\s*\)/],
    ["renderer", /new\s+THREE\.WebGLRenderer|getContext\s*\(\s*["'](?:2d|webgl2?)["']/], ["render-call", /\.render\s*\(/],
    ["camera", /new\s+THREE\.\w*Camera|\.lookAt\s*\(/], ["shader", /ShaderMaterial|RawShaderMaterial|gl_FragColor|fragmentShader|vertexShader/],
    ["dispose", /\.dispose\s*\(/], ["return-jsx", /^\s*return\s*\(?\s*</], ["props", /\b(frame|time|width|height|interactive)\b.*[}=]/],
  ];
  lines.forEach((text, i) => {
    for (const [kind, re] of rules) if (re.test(text)) { marks.push({ line: i + 1, kind, text: text.trim().slice(0, 140) }); break; }
  });
  return { lines: lines.length, bytes: source.length, hash: sourceHash(source), landmarks: marks.slice(0, 300) };
}

const edit = z.union([
  z.strictObject({ oldText: z.string().min(1).max(100_000), newText: z.string().max(200_000),
    occurrence: z.int().min(1).optional().describe("Which occurrence to replace when oldText appears more than once (1-based); otherwise it must be unique") }),
  z.strictObject({ startLine: z.int().min(1), endLine: z.int().min(0).describe("Inclusive; endLine = startLine - 1 inserts before startLine"), newText: z.string().max(200_000) }),
]);

/** Applies edits in order; throws with a precise reason when an edit does not apply. */
export function applyEdits(source: string, edits: z.infer<typeof edit>[]): string {
  let text = source;
  edits.forEach((e, n) => {
    if ("oldText" in e) {
      const positions: number[] = [];
      for (let i = text.indexOf(e.oldText); i >= 0; i = text.indexOf(e.oldText, i + 1)) positions.push(i);
      if (!positions.length) throw new Error(`Edit ${n + 1}: oldText was not found (it must match the current source exactly, including whitespace). Read the lines again with read_source.`);
      if (positions.length > 1 && !e.occurrence) throw new Error(`Edit ${n + 1}: oldText occurs ${positions.length} times; include more context or give "occurrence".`);
      const at = positions[(e.occurrence ?? 1) - 1];
      if (at === undefined) throw new Error(`Edit ${n + 1}: occurrence ${e.occurrence} does not exist (${positions.length} found).`);
      text = text.slice(0, at) + e.newText + text.slice(at + e.oldText.length);
    } else {
      const lines = text.split("\n");
      if (e.startLine > lines.length + 1 || e.endLine > lines.length || e.endLine < e.startLine - 1)
        throw new Error(`Edit ${n + 1}: line range ${e.startLine}–${e.endLine} is outside the source (${lines.length} lines).`);
      lines.splice(e.startLine - 1, e.endLine - e.startLine + 1, ...(e.newText === "" ? [] : e.newText.split("\n")));
      text = lines.join("\n");
    }
  });
  return text;
}

export const sourceTools = [
  defineTool({
    name: "read_source", risk: "read", capability: "ai.use",
    description: "Read the COMPLETE source of a scene, visual layer or code resource, with line numbers, in pages. The result states which lines are shown " +
      "and how many exist; when hasMore is true, call again with startLine = nextStartLine. Never conclude that code is missing until you have read every page. " +
      "Use outline_source first for large files and search_source to find specific code.",
    input: target.extend({ startLine: z.int().min(1).default(1), maxLines: z.int().min(1).max(2000).default(600) }),
    async run(input, ctx) {
      const { production, version } = await load(ctx, input.productionId);
      const where = await locate(ctx, production, input);
      const all = where.code.source.split("\n");
      const lines: string[] = [];
      let chars = 0;
      for (let i = input.startLine - 1; i < all.length && lines.length < input.maxLines; i++) {
        if (chars + all[i].length > PAGE_CHARS && lines.length) break;
        lines.push(all[i]); chars += all[i].length + 1;
      }
      const end = input.startLine + lines.length - 1;
      const hasMore = end < all.length;
      return { ok: true, summary: `${where.label}: lines ${input.startLine}–${end} of ${all.length}` + (hasMore ? ` (MORE FOLLOWS: continue at line ${end + 1})` : " (end of source)") + `, hash ${sourceHash(where.code.source)}.`,
        data: { draftVersion: version, language: where.code.language, totalLines: all.length, bytes: where.code.source.length, hash: sourceHash(where.code.source),
          startLine: input.startLine, endLine: end, hasMore, nextStartLine: hasMore ? end + 1 : null, editable: where.editable, source: numbered(lines, input.startLine) } };
    },
  }),
  defineTool({
    name: "outline_source", risk: "read", capability: "ai.use",
    description: "Structural outline of a source with line numbers: imports, components/functions, hooks and their dependency arrays, renderer creation, render calls, cameras, shaders, dispose calls and the returned JSX.",
    input: target,
    async run(input, ctx) {
      const { production } = await load(ctx, input.productionId);
      const where = await locate(ctx, production, input);
      const result = outline(where.code.source);
      return { ok: true, summary: `${where.label}: ${result.lines} lines, ${result.landmarks.length} landmarks.`, data: result };
    },
  }),
  defineTool({
    name: "search_source", risk: "read", capability: "ai.use",
    description: "Search the code of every scene, visual layer and pinned code resource of a production (or one target) for text or a regular expression. Returns matching lines with line numbers and context.",
    input: z.strictObject({ productionId: uuid, query: z.string().min(1).max(300), regex: z.boolean().default(false), caseSensitive: z.boolean().default(false),
      sceneId: z.string().max(100).optional(), layerId: z.string().max(100).optional(), context: z.int().min(0).max(5).default(1), limit: z.int().min(1).max(200).default(60) }),
    async run(input, ctx) {
      const { production } = await load(ctx, input.productionId);
      let pattern: RegExp;
      try { pattern = new RegExp(input.regex ? input.query : input.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), input.caseSensitive ? "" : "i"); }
      catch (e) { return { ok: false, summary: "Invalid regular expression: " + (e instanceof Error ? e.message : String(e)) }; }
      const sources: { label: string; target: Record<string, string>; source: string }[] = [];
      const walk = (scene: Production["scenes"][number], elements: VisualElement[]) => { for (const el of elements) {
        if (el.code && (!input.layerId || el.id === input.layerId)) sources.push({ label: `layer "${el.name}"`, target: { sceneId: scene.id, layerId: el.id }, source: el.code.source });
        walk(scene, el.children); } };
      for (const scene of production.scenes) {
        if (input.sceneId && scene.id !== input.sceneId && scene.name !== input.sceneId) continue;
        if (scene.code && !input.layerId) sources.push({ label: `scene "${scene.name}"`, target: { sceneId: scene.id }, source: scene.code.source });
        walk(scene, scene.visuals);
      }
      const matches: unknown[] = [];
      let total = 0;
      for (const s of sources) {
        const lines = s.source.split("\n");
        lines.forEach((line, i) => {
          if (!pattern.test(line)) return;
          total++;
          if (matches.length < input.limit) matches.push({ ...s.target, where: s.label, line: i + 1,
            context: numbered(lines.slice(Math.max(0, i - input.context), i + input.context + 1), Math.max(1, i + 1 - input.context)) });
        });
      }
      return { ok: true, summary: `${total} match(es) in ${sources.length} source(s)` + (total > matches.length ? `; showing the first ${matches.length}` : "") + ".", data: { matches, total } };
    },
  }),
  defineTool({
    name: "patch_source", risk: "draft", capability: "ai.use",
    description: "Change a few lines of a scene or layer without rewriting it: exact-match replacements (oldText must match the current source exactly and be unique, or give occurrence) " +
      "or line-range replacements (line numbers from read_source). Pass expectedHash from read_source/outline_source so edits apply only to the source you read. " +
      "The result is syntax-checked and runtime-linted before saving; the previous draft is kept as a checkpoint revision once per job. Returns the diff. Render afterwards to verify.",
    input: target.extend({ expectedHash: z.string().length(16).optional(), edits: z.array(edit).min(1).max(40), note: z.string().max(300).optional() }),
    async run(input, ctx) {
      const working = await load(ctx, input.productionId);
      const where = await locate(ctx, working.production, input);
      if (!where.editable || !where.set) return { ok: false, summary: `${where.label} is not editable here: code resources are versioned resources; change the production's scene or layer instead.` };
      const before = where.code.source;
      if (input.expectedHash && input.expectedHash !== sourceHash(before))
        return { ok: false, summary: `The source changed since you read it (hash ${sourceHash(before)}, expected ${input.expectedHash}). Read it again before patching.` };
      let after: string;
      try { after = applyEdits(before, input.edits); } catch (e) { return { ok: false, summary: e instanceof Error ? e.message : String(e) }; }
      if (after === before) return { ok: false, summary: "The edits do not change the source." };
      const code: CodeModule = { language: where.code.language, source: after };
      const check = checkSceneCode(code, working.production.resources.map((ref) => ref.id));
      if (!check.ok) return { ok: false, summary: "Not saved: the patched source does not compile:\n" + check.errors.join("\n") };
      const lint = lintSceneRuntime(after, working.production.settings.mode);
      if (lint.length) return { ok: false, summary: "Not saved: the patched source violates the runtime contract:\n" + lint.join("\n") };
      const key = `checkpoint:${input.productionId}`;
      let checkpoint: string | null = null;
      if (!ctx.dryRun && !(await ctx.store.getArtifact(ctx.jobId, "production-draft", key))) {
        const saved = await saveProduction(ctx.db, working.production, working.version, { label: "Before AI source edits", kind: "checkpoint",
          description: `Automatic checkpoint before AI patches (job ${ctx.jobId}).` });
        checkpoint = saved.revision ?? null;
        await ctx.store.putArtifact(ctx.jobId, "production-draft", key, { revision: checkpoint });
      }
      const { version } = await mutateProduction(ctx, input.productionId, (p) => where.set!(p, code));
      const diff = compactDiff(lineDiff(before, after), 2).map((l) => l.kind === "skip" ? `… ${l.count} unchanged line(s)` : (l.kind === "add" ? "+ " : l.kind === "remove" ? "- " : "  ") + l.text).join("\n");
      return { ok: true, summary: `Patched ${where.label} (${input.edits.length} edit(s)); draft v${version}; new hash ${sourceHash(after)}` +
          (checkpoint ? `; previous draft kept as checkpoint revision ${checkpoint}` : "") + ". Render to verify the result.",
        data: { version, hash: sourceHash(after), checkpointRevision: checkpoint, diff: diff.slice(0, 20_000) } };
    },
  }),
  defineTool({
    name: "diff_source", risk: "read", capability: "ai.use",
    description: "Show what changed in a scene or layer's source between a saved revision and the working draft (or between two revisions).",
    input: target.extend({ fromRevisionId: uuid, toRevisionId: uuid.optional() }),
    async run(input, ctx) {
      const from = await loadProductionRevision(ctx.db, input.productionId, input.fromRevisionId);
      if (!from) return { ok: false, summary: "Revision not found." };
      const to = input.toRevisionId ? await loadProductionRevision(ctx.db, input.productionId, input.toRevisionId) : (await load(ctx, input.productionId)).production;
      if (!to) return { ok: false, summary: "Revision not found." };
      const a = await locate(ctx, from, input).then((l) => l.code.source).catch(() => "");
      const b = await locate(ctx, to, input).then((l) => l.code.source).catch(() => "");
      const diff = compactDiff(lineDiff(a, b), 2);
      const changed = diff.filter((l) => l.kind === "add" || l.kind === "remove").length;
      return { ok: true, summary: changed ? `${changed} changed line(s).` : "No differences.",
        data: { diff: diff.map((l) => l.kind === "skip" ? `… ${l.count} unchanged line(s)` : (l.kind === "add" ? "+ " : l.kind === "remove" ? "- " : "  ") + l.text).join("\n").slice(0, 30_000) } };
    },
  }),
];
