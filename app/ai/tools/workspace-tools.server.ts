// The AI execution environment's tools: the persistent workspace, Interactive Timeline authoring,
// bounded execution (run, interact, observe), narration preparation with measured durations and
// objective audio diagnostics. All operate on the saved working draft through existing services:
// the production schema and validation, the headless renderer used by export, the prepared-narration
// store used by Studio and the offline audio mixer used by MP4 export.
import { z } from "zod";
import type { Production } from "../../production";
import { analyzeInteraction, interactionSchema, type InteractionDefinition } from "../../production/interaction";
import { loadWorkingProduction } from "../../production/service.server";
import { collectRenderResources } from "../../export/render-resources.server";
import { executeProductionScript, renderAudioPcm, type ExecutionStep } from "../../export/render.server";
import { audioReport } from "../../export/audio-metrics";
import { renderingAvailable, captureViewport, exclusiveRender } from "../render/frames.server";
import { ObservationCache, observationKey } from "../render/observation-cache";

/** Execution results by draft digest, script, viewport and policy (identical runs are not repeated). */
export const executionCache = new ObservationCache<Awaited<ReturnType<typeof executeProductionScript>>>(12, 48 * 1024 * 1024);
import { narrationKey, narrationSettings } from "../../runtime/audio/narration/prepared";
import { lookupPreparedNarration, storePreparedNarration } from "../../runtime/audio/narration/store.server";
import { synthesizeNarration } from "../../runtime/audio/narration/kokoro.server";
import { decodeToSpeechWav } from "../../runtime/audio/narration/encode.server";
import { narrationEncoder } from "../../runtime/audio/narration/store.server";
import { MEDIA_BUCKET } from "../../resources/media.server";
import { compareTranscript } from "../workspace/transcript";
import { attachPreparedNarration } from "../../studio/narration-commands";
import { defineTool, type ToolContext } from "./registry";
import { mutateProduction } from "./production-tools.server";
import {
  emptyWorkspace, liveFacts, productionDigest, readWorkspace, recordFinding, recordObservation, resolveFinding, workspaceBrief,
  type Perception, type Workspace,
} from "../workspace/workspace";

const uuid = z.uuid();

// ---- persistence -------------------------------------------------------------------------------

/** Jobs without a conversation (tests, pipeline) keep their workspace for the job only. */
const jobWorkspaces = new Map<string, Workspace>();

/**
 * Conversations whose stored workspace could not be written (e.g. the workspace migration is not yet
 * applied): the workspace then lives in this process only, and the brief says so.
 */
const unpersisted = new Map<string, Workspace>();
export const workspacePersistenceDegraded = (conversationId: string | null | undefined) => !!conversationId && unpersisted.has(conversationId);

export async function loadWorkspace(ctx: Pick<ToolContext, "store" | "conversationId" | "jobId">): Promise<Workspace> {
  if (!ctx.conversationId) return structuredClone(jobWorkspaces.get(ctx.jobId) ?? emptyWorkspace());
  const fallback = unpersisted.get(ctx.conversationId);
  if (fallback) return structuredClone(fallback);
  return readWorkspace(await ctx.store.getWorkspace(ctx.conversationId).catch(() => null));
}

let saving: Promise<unknown> = Promise.resolve();
/** Serialised read-modify-write of the workspace (tools of one turn run sequentially, but be safe). */
export function updateWorkspace(ctx: Pick<ToolContext, "store" | "conversationId" | "jobId">, change: (ws: Workspace) => Workspace): Promise<Workspace> {
  const run = saving.then(async () => {
    const next = change(await loadWorkspace(ctx));
    if (!ctx.conversationId) { jobWorkspaces.set(ctx.jobId, next); if (jobWorkspaces.size > 200) jobWorkspaces.delete(jobWorkspaces.keys().next().value!); }
    else {
      try {
        await ctx.store.saveWorkspace(ctx.conversationId, next);
        unpersisted.delete(ctx.conversationId);
      } catch (error) {
        unpersisted.set(ctx.conversationId, next);
        if (unpersisted.size > 200) unpersisted.delete(unpersisted.keys().next().value!);
        console.warn("[ai] workspace not persisted:", error instanceof Error ? error.message : error);
      }
    }
    return next;
  });
  saving = run.catch(() => {});
  return run;
}

/** Observations whose images were returned this job and await a vision model, by job. */
const awaitingPerception = new Map<string, Set<string>>();

async function observe(ctx: ToolContext, production: Production, version: number, kind: "frames" | "execution" | "audio" | "narration" | "review" | "note",
  summary: string, perception: Perception): Promise<string> {
  let id = "";
  await updateWorkspace(ctx, (ws) => {
    const next = recordObservation(ws, { productionId: production.id, version, digest: productionDigest(production), kind, summary, perception }, new Date().toISOString());
    id = next.observations.at(-1)!.id;
    return next;
  }).catch(() => {});
  if (perception === "not-seen" && id) awaitingPerception.set(ctx.jobId, new Set([...(awaitingPerception.get(ctx.jobId) ?? []), id]));
  return id;
}

/**
 * Called by the assistant graph after a vision-capable model actually received this job's images: the
 * observations that produced them become "seen". Never called when the images were only described,
 * replaced by a note, or the vision request failed.
 */
export async function markPerceived(ctx: ToolContext): Promise<void> {
  const ids = awaitingPerception.get(ctx.jobId);
  if (!ids?.size) return;
  awaitingPerception.delete(ctx.jobId);
  await updateWorkspace(ctx, (ws) => ({ ...ws, observations: ws.observations.map((o) => ids.has(o.id) && o.perception === "not-seen" ? { ...o, perception: "seen" as const } : o) })).catch(() => {});
}

/** The bounded per-turn brief (see workspace.ts), for the system prompt. */
export async function workspaceContext(ctx: ToolContext, studio?: { productionId?: string; sceneId?: string; frame?: number; unsaved?: boolean }): Promise<string> {
  const ws = await loadWorkspace(ctx);
  const productionId = studio?.productionId ?? ws.productionId;
  if (!productionId && !ws.observations.length && !ws.findings.length) return "";
  const working = productionId ? await loadWorkingProduction(ctx.db, productionId).catch(() => null) : null;
  const brief = workspaceBrief(ws, working ? liveFacts(working.production, working.version) : null,
    { studio: studio?.sceneId || studio?.unsaved ? { sceneId: studio.sceneId, frame: studio.frame, unsaved: studio.unsaved } : undefined });
  const degraded = workspacePersistenceDegraded(ctx.conversationId) ? " NOTE: the workspace could not be stored and lasts only while this server runs." : "";
  return brief ? "AI WORKSPACE" + degraded + " (persists across turns; observations marked STALE were made on an older draft; [seen] = a vision model received the images, [not-seen] = images were produced but not perceived, [heard] = an audio model transcribed the narration, [technical] = measurements, not perception):\n" + brief : "";
}

async function working(ctx: ToolContext, productionId: string) {
  const loaded = await loadWorkingProduction(ctx.db, productionId);
  if (!loaded) throw new Error("Production not found or not editable.");
  return loaded;
}

// ---- tools -------------------------------------------------------------------------------------

const stepSchema: z.ZodType<ExecutionStep> = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("seek"), frame: z.int().min(0) }),
  z.strictObject({ op: z.literal("advance"), seconds: z.number().min(0).max(600) }),
  z.strictObject({ op: z.literal("policy"), value: z.enum(["viewer", "canonical", "author"]) }),
  z.strictObject({ op: z.literal("set"), values: z.record(z.string().max(40), z.union([z.number(), z.boolean(), z.string().max(200)])) }),
  z.strictObject({ op: z.literal("complete"), skip: z.boolean().optional() }),
  z.strictObject({ op: z.literal("reset") }),
  z.strictObject({ op: z.literal("click"), selector: z.string().max(200) }),
  z.strictObject({ op: z.literal("fill"), selector: z.string().max(200), value: z.string().max(200) }),
  z.strictObject({ op: z.literal("press"), selector: z.string().max(200), key: z.string().max(40) }),
  z.strictObject({ op: z.literal("wait"), ms: z.int().min(0).max(5000) }),
  z.strictObject({ op: z.literal("capture"), label: z.string().max(80).optional() }),
  z.strictObject({ op: z.literal("expect"), blocked: z.boolean().optional(), checkpoint: z.string().max(80).nullable().optional(),
    sceneId: z.string().max(100).optional(), state: z.record(z.string().max(40), z.union([z.number(), z.boolean(), z.string().max(200)])).optional(),
    frameAtLeast: z.int().min(0).optional(), frameAtMost: z.int().min(0).optional(),
    text: z.strictObject({ selector: z.string().max(200), contains: z.string().max(200) }).optional() }),
]) as z.ZodType<ExecutionStep>;

export const workspaceTools = [
  defineTool({
    name: "get_workspace", risk: "read", capability: "ai.use",
    description: "Read your persistent Studio workspace for this conversation: the production you are working on (live draft facts: version, scenes, " +
      "Interactive Timeline structure and validation, narration status), your focus, every recorded observation (with perception label and whether " +
      "it is stale) and every finding. A summary is already in your context; use this for full detail.",
    input: z.strictObject({ productionId: uuid.optional() }),
    async run(input, ctx) {
      const ws = await loadWorkspace(ctx);
      const id = input.productionId ?? ws.productionId;
      const loaded = id ? await loadWorkingProduction(ctx.db, id).catch(() => null) : null;
      const live = loaded ? liveFacts(loaded.production, loaded.version) : null;
      return { ok: true, summary: workspaceBrief(ws, live) || "The workspace is empty.", data: { live, workspace: ws } };
    },
  }),
  defineTool({
    name: "set_focus", risk: "memory", capability: "ai.use",
    description: "Record what you are working on in the workspace: the production, scene, frame and a short note. Persists across turns.",
    input: z.strictObject({ productionId: uuid, sceneId: z.string().max(100).optional(), frame: z.int().min(0).optional(), note: z.string().max(300).optional() }),
    async run(input, ctx) {
      await updateWorkspace(ctx, (ws) => ({ ...ws, productionId: input.productionId,
        focus: { ...(input.sceneId ? { sceneId: input.sceneId } : {}), ...(input.frame !== undefined ? { frame: input.frame } : {}), ...(input.note ? { note: input.note } : {}) } }));
      return { ok: true, summary: "Focus recorded." };
    },
  }),
  defineTool({
    name: "record_finding", risk: "memory", capability: "ai.use",
    description: "Record a weakness you found (from execution, frames, audio diagnostics, review or reasoning) so it is tracked until verified fixed. " +
      "Severity: blocker (broken), major (clearly hurts learning or quality), minor, note.",
    input: z.strictObject({ productionId: uuid.optional(), severity: z.enum(["blocker", "major", "minor", "note"]), text: z.string().trim().min(4).max(400),
      source: z.string().max(60).default("ai") }),
    async run(input, ctx) {
      const version = input.productionId ? (await loadWorkingProduction(ctx.db, input.productionId).catch(() => null))?.version : undefined;
      let id = "";
      await updateWorkspace(ctx, (ws) => { const r = recordFinding(ws, { ...input, ...(version !== undefined ? { version } : {}) }, new Date().toISOString()); id = r.id; return r.workspace; });
      return { ok: true, summary: `Finding ${id} recorded.`, data: { id } };
    },
  }),
  defineTool({
    name: "resolve_finding", risk: "memory", capability: "ai.use",
    description: "Mark a finding fixed (only after re-executing or re-observing and verifying it) or dismissed (with the reason).",
    input: z.strictObject({ id: z.string().max(12), status: z.enum(["fixed", "dismissed"]), resolution: z.string().trim().min(4).max(300) }),
    async run(input, ctx) {
      await updateWorkspace(ctx, (ws) => resolveFinding(ws, input.id, input.status, input.resolution));
      return { ok: true, summary: `Finding ${input.id} ${input.status}.` };
    },
  }),
  defineTool({
    name: "set_interaction", risk: "draft", capability: "ai.agent",
    description: "Create, replace or remove a production's Interactive Timeline definition (canonical `interaction` JSON: typed variables, blocking checkpoints with " +
      "requirements and outcomes, continuous regions, conditional routes, forward-only jumps, interaction-only sounds). Makes the production mode `hybrid` " +
      "(shown as Interactive Timeline). Fully validated (references, frames, forward jumps, reachability); returns the reachability analysis. " +
      "Read the interactive-timeline skill first.",
    input: z.strictObject({ productionId: uuid,
      interaction: z.union([z.record(z.string(), z.unknown()), z.string(), z.null()])
        .describe("The full interaction definition object (version 1: variables, checkpoints, regions, routes, sounds), or null to remove it") }),
    async run(input, ctx) {
      let definition: InteractionDefinition | undefined;
      if (input.interaction !== null) {
        // Models often send the nested object as JSON text.
        let raw: unknown = input.interaction;
        if (typeof raw === "string") {
          try { raw = JSON.parse(raw); }
          catch { return { ok: false, summary: "Invalid interaction definition: send a JSON object (or a string containing valid JSON); the text did not parse." }; }
        }
        const parsed = interactionSchema.safeParse(raw);
        if (!parsed.success) return { ok: false, summary: "Invalid interaction definition: " + parsed.error.issues.slice(0, 8).map((i) => `${i.path.join(".")} ${i.message}`).join("; ") };
        definition = parsed.data as InteractionDefinition;
      }
      const { production, version } = await mutateProduction(ctx, input.productionId, (p) => {
        if (definition) { p.settings.mode = "hybrid"; p.interaction = definition; }
        else delete p.interaction;
      });
      const analysis = production.interaction ? analyzeInteraction(production) : null;
      return { ok: true, summary: definition
        ? `Interactive Timeline saved (draft v${version}): ${definition.variables.length} variable(s), ${definition.checkpoints.length} checkpoint(s), ` +
          `${definition.regions.length} region(s), ${definition.routes.length} route(s). Paths analysed: ${analysis!.paths}${analysis!.bounded ? " (bounded)" : ""}.` +
          (analysis!.warnings.length ? "\nWarnings:\n- " + analysis!.warnings.join("\n- ") : "\nNo reachability warnings.")
        : `Interactive Timeline removed (draft v${version}).`,
        data: { version, analysis } };
    },
  }),
  defineTool({
    name: "execute_production", risk: "read", capability: "ai.use",
    description: "Run a production's working draft in a bounded, isolated execution session (fresh headless browser, same runtime, sandbox and interaction bridge " +
      "as public playback) and observe it. Script steps (≤ 40): seek {frame}, advance {seconds} (simulated playback; stops at checkpoints and follows routes), " +
      "policy {viewer|canonical|author} (default viewer), click/fill/press {selector} (a viewer acting inside the production; writes go through the validated " +
      "bridge), wait {ms}, set {values} (host/author write), complete {skip?} (Continue at a checkpoint), reset, capture {label} (≤ 8 images, shown to you), " +
      "expect {blocked, checkpoint, sceneId, state, frameAtLeast, frameAtMost, text:{selector,contains}}. Returns a step log with frame, scene, blocked " +
      "checkpoint and state after every step, expectation results, captures with objective image statistics, and runtime errors. Use it to test " +
      "checkpoints, branches, state carried across scenes, seeking and interaction before claiming they work.",
    input: z.strictObject({ productionId: uuid, steps: z.array(stepSchema).min(1).max(40), viewport: z.enum(["desktop", "mobile"]).optional(),
      policy: z.enum(["viewer", "canonical", "author"]).optional() }),
    async run(input, ctx) {
      if (!renderingAvailable()) return { ok: false, summary: "No render worker is configured (set WISNIP_EXPORT_CHROMIUM)." };
      const { production, version } = await working(ctx, input.productionId);
      const viewport = captureViewport(production, { viewport: input.viewport ?? "desktop" });
      const key = observationKey(productionDigest(production), { steps: input.steps, viewport, policy: input.policy ?? "viewer" });
      const cached = executionCache.get(key);
      const result = cached ?? await exclusiveRender(async () => {
        const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(240_000)]);
        const { resources, signedAssets } = await collectRenderResources(ctx.db, production, signal);
        return executeProductionScript(production, viewport, resources, signedAssets, signal, input.steps, { policy: input.policy });
      });
      if (!cached && !result.errors.length) executionCache.set(key, result, result.captures.reduce((n, c) => n + c.image.length, 0) + 4096);
      const images = result.captures.map((c) => ({ label: `${c.label} (frame ${c.frame})`, dataUrl: `data:${c.mimeType};base64,` + c.image.toString("base64") }));
      if (images.length) ctx.emit({ type: "frames", images: images.map((image, i) => ({ frame: result.captures[i].frame, dataUrl: image.dataUrl })) });
      const failed = result.log.filter((entry) => !entry.ok);
      const lines = result.log.map((e) => `${e.index + 1}. ${e.op}${e.detail ? ` "${e.detail}"` : ""}: ${e.ok ? "ok" : "FAILED"} · frame ${e.frame} · scene ${e.sceneId ?? "?"}` +
        (e.blocked ? ` · BLOCKED at ${e.checkpoint}` : "") + (e.state ? ` · state ${JSON.stringify(e.state)}` : "") + (e.error ? ` · ${e.error}` : ""));
      const flagged = result.captures.filter((c) => c.stats.verdict !== "ok");
      const summary = [
        `Executed ${result.log.length} step(s) in ${result.metrics.totalMs} ms: ${failed.length ? failed.length + " failed" : "all passed"}.` +
          (cached ? " (Identical script on the unchanged draft: result reused from the observation cache.)" : ""),
        ...lines.slice(0, 40),
        result.errors.length ? "Runtime errors:\n" + result.errors.join("\n") : "No runtime errors.",
        flagged.length ? "Objective image checks flagged: " + flagged.map((c) => `${c.label} is ${c.stats.verdict}`).join("; ") : "",
        // Observed live: state set directly was reported as "the continuous interaction works" although the scene had no control.
        input.steps.some((s) => s.op === "set") ? "NOTE: `set` and `complete` are author shortcuts that bypass the production's UI. They show what the timeline does with that state, " +
          "not that a viewer can produce it: verify viewer interaction with click/fill/press on the production's own controls." : "",
        images.length ? "The captures are shown to you after this result; describe only what you actually see in them." : "",
      ].filter(Boolean).join("\n");
      const observation = await observe(ctx, production, version, "execution",
        `${result.log.length} steps, ${failed.length} failed${failed.length ? ` (${failed.slice(0, 2).map((f) => `${f.op}: ${f.error}`).join("; ")})` : ""}; ` +
        `${result.captures.length} capture(s); ${result.errors.length} runtime error(s).`, images.length ? "not-seen" : "technical");
      return { ok: failed.length === 0 && result.errors.length === 0, summary, images,
        data: { observation, log: result.log, errors: result.errors, captures: result.captures.map((c) => ({ label: c.label, frame: c.frame, stats: c.stats })), metrics: result.metrics } };
    },
  }),
  defineTool({
    name: "prepare_narration", risk: "draft", capability: "ai.agent",
    description: "Prepare real narration audio for a production's narration clips with the Kokoro voice model (the same model, voices and storage as Studio): " +
      "synthesizes on the server, encodes, stores it as the clip's prepared resource and returns the MEASURED duration of every clip. Identical narration " +
      "(same text, voice, speed) is reused from the cache instead of being synthesized again. fitClips extends a clip that is shorter than its speech " +
      "(within its scene). Use the measured durations to pace scenes, animation and subtitles.",
    input: z.strictObject({ productionId: uuid, audioIds: z.array(z.string().max(100)).max(40).optional().describe("Default: every narration clip"),
      regenerate: z.boolean().optional(), fitClips: z.boolean().optional() }),
    async run(input, ctx) {
      const { production } = await working(ctx, input.productionId);
      const clips = production.scenes.flatMap((scene) => scene.audio.filter((a) => a.source.type === "narration" && (!input.audioIds || input.audioIds.includes(a.id)))
        .map((clip) => ({ scene, clip })));
      if (!clips.length) return { ok: false, summary: "No narration clips to prepare." };
      const prepared: { sceneId: string; clipId: string; key: string; resource: Awaited<ReturnType<typeof storePreparedNarration>>["resource"]; seconds: number; reused: boolean; synthesisMs?: number }[] = [];
      const failures: string[] = [];
      for (const { scene, clip } of clips) {
        ctx.signal.throwIfAborted();
        try {
          const settings = narrationSettings(clip);
          const key = await narrationKey(settings);
          const existing = input.regenerate ? null : await lookupPreparedNarration(ctx.db, key);
          if (existing) {
            prepared.push({ sceneId: scene.id, clipId: clip.id, key, resource: existing, seconds: Number((existing.metadata as { duration?: number }).duration) || 0, reused: true });
            continue;
          }
          const voice = await synthesizeNarration(settings, ctx.signal);
          const stored = await storePreparedNarration(ctx.db, settings, voice.wav, ctx.signal, { regenerate: input.regenerate });
          prepared.push({ sceneId: scene.id, clipId: clip.id, key: stored.key, resource: stored.resource, seconds: stored.duration || voice.seconds, reused: false, synthesisMs: voice.synthesisMs });
        } catch (error) {
          failures.push(`${clip.id}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (!prepared.length) return { ok: false, summary: "Narration preparation failed:\n" + failures.join("\n") };
      const fps = production.settings.fps;
      const fitted: string[] = [], tooLong: string[] = [];
      const { production: saved, version } = await mutateProduction(ctx, input.productionId, (p) => {
        for (const item of prepared) {
          attachPreparedNarration(p, item.sceneId, item.clipId, item.resource, item.key);
          const scene = p.scenes.find((s) => s.id === item.sceneId)!;
          const clip = scene.audio.find((a) => a.id === item.clipId)!;
          const needed = Math.ceil((item.seconds + 0.15) * fps);
          if (needed > clip.durationInFrames) {
            const room = scene.durationInFrames - clip.startFrame;
            if (input.fitClips && needed <= room) { clip.durationInFrames = needed; fitted.push(item.clipId); }
            else tooLong.push(`${item.clipId} needs ${(needed / fps).toFixed(2)} s but its clip is ${(clip.durationInFrames / fps).toFixed(2)} s` +
              (needed > room ? ` and only ${(room / fps).toFixed(2)} s remain in scene ${scene.id}` : ""));
          }
        }
      });
      const now = new Date().toISOString();
      await updateWorkspace(ctx, (ws) => ({ ...ws, productionId: saved.id,
        narration: { ...ws.narration, ...Object.fromEntries(prepared.map((p) => [p.clipId, { seconds: Math.round(p.seconds * 1000) / 1000, digest: p.key.slice(0, 16), at: now }])) } }));
      await observe(ctx, saved, version, "narration", `Prepared ${prepared.length} clip(s) (${prepared.filter((p) => p.reused).length} from cache): ` +
        prepared.map((p) => `${p.clipId} ${p.seconds.toFixed(2)} s`).join(", ") + (tooLong.length ? `; ${tooLong.length} clip(s) shorter than their speech` : ""), "technical");
      return { ok: failures.length === 0 && tooLong.length === 0, data: { version, prepared: prepared.map(({ resource: _r, ...rest }) => rest), fitted, tooLong, failures },
        summary: [`Prepared narration for ${prepared.length} clip(s) (draft v${version}); ${prepared.filter((p) => p.reused).length} reused from cache.`,
          ...prepared.map((p) => `- ${p.clipId} (${p.sceneId}): measured ${p.seconds.toFixed(2)} s${p.reused ? " (cached)" : p.synthesisMs ? ` (synthesized in ${(p.synthesisMs / 1000).toFixed(1)} s)` : ""}`),
          fitted.length ? `Extended to fit their speech: ${fitted.join(", ")}.` : "",
          tooLong.length ? "Cut-off risk (speech longer than the clip):\n- " + tooLong.join("\n- ") : "",
          failures.length ? "Failed:\n- " + failures.join("\n- ") : ""].filter(Boolean).join("\n") };
    },
  }),
  defineTool({
    name: "listen_narration", risk: "read", capability: "ai.use",
    description: "Have an audio-capable model actually LISTEN to prepared narration clips and transcribe them, then compare the transcript with the " +
      "script (word accuracy, missed and added words). This is genuine perception of intelligibility and pronunciation, unlike analyze_audio's " +
      "measurements. If no audio-capable model succeeds, the result says nothing was heard; never claim otherwise.",
    input: z.strictObject({ productionId: uuid, audioIds: z.array(z.string().max(100)).max(6).optional() }),
    async run(input, ctx) {
      if (!ctx.gateway) return { ok: false, summary: "No model gateway is available for listening. Nothing was heard." };
      const { production, version } = await working(ctx, input.productionId);
      const clips = production.scenes.flatMap((scene) => scene.audio.filter((a) => a.source.type === "narration" && (!input.audioIds || input.audioIds.includes(a.id))))
        .slice(0, 6);
      if (!clips.length) return { ok: false, summary: "No narration clips to listen to." };
      const results: { id: string; heard: boolean; model?: string; transcript?: string; accuracy?: number; missed?: string[]; added?: string[]; error?: string }[] = [];
      for (const clip of clips) {
        ctx.signal.throwIfAborted();
        try {
          const settings = narrationSettings(clip);
          const resource = await lookupPreparedNarration(ctx.db, await narrationKey(settings));
          if (!resource || resource.source.type !== "asset") { results.push({ id: clip.id, heard: false, error: "not prepared (run prepare_narration)" }); continue; }
          const download = await ctx.db.storage.from(MEDIA_BUCKET).download(resource.source.path);
          if (download.error || !download.data) throw new Error("the narration asset could not be read");
          const wav = await decodeToSpeechWav(Buffer.from(await download.data.arrayBuffer()), narrationEncoder(), ctx.signal);
          const answer = await ctx.gateway.complete({ purpose: "listen-narration", requirements: { audio: true }, maxTokens: 1500, temperature: 0, signal: ctx.signal,
            messages: [{ role: "user", content: [{ type: "text", text: "Transcribe this speech exactly, word for word. Output only the transcript." },
              { type: "audio", data: wav.toString("base64"), format: "wav" }] }] });
          const transcript = answer.content.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
          // A model that cannot hear says so instead of transcribing; that is not a transcript.
          if (/don.t (see|hear|have)|no audio|can.t (hear|listen)|base64|unable to (transcribe|hear)/i.test(transcript)) {
            results.push({ id: clip.id, heard: false, model: answer.model, error: "the model could not perceive the audio" });
            continue;
          }
          results.push({ id: clip.id, heard: true, model: answer.model, transcript: transcript.slice(0, 600), ...compareTranscript(settings.text, transcript) });
        } catch (error) {
          results.push({ id: clip.id, heard: false, error: error instanceof Error ? error.message.slice(0, 200) : String(error) });
        }
      }
      const heard = results.filter((r) => r.heard);
      await observe(ctx, production, version, "narration", `Listened to ${heard.length}/${results.length} clip(s)` +
        (heard.length ? ": " + heard.map((r) => `${r.id} ${Math.round((r.accuracy ?? 0) * 100)}% words`).join(", ") : "; nothing was heard"), heard.length ? "heard" : "technical");
      return { ok: heard.length === results.length && heard.every((r) => (r.accuracy ?? 0) >= 0.9), data: { results },
        summary: [heard.length ? `Heard ${heard.length}/${results.length} clip(s) through ${[...new Set(heard.map((r) => r.model))].join(", ")}.` : "Nothing was heard: no audio-capable model succeeded. Do not claim to have listened.",
          ...results.map((r) => r.heard ? `- ${r.id}: ${Math.round((r.accuracy ?? 0) * 100)}% of script words heard` +
            (r.missed?.length ? `; missed: ${r.missed.join(" ")}` : "") + (r.added?.length ? `; heard instead/extra: ${r.added.join(" ")}` : "") + `\n  Transcript: "${r.transcript}"`
            : `- ${r.id}: NOT heard (${r.error})`)].join("\n") };
    },
  }),
  defineTool({
    name: "analyze_audio", risk: "read", capability: "ai.use",
    description: "Render a production's timeline audio offline (the MP4 export mixer) and measure it objectively: peak/RMS and headroom, clipping, silences, " +
      "abrupt cuts, each narration clip's actual speech span versus its clip (onset delay, cut-off, overlong clip), subtitle timing versus the speech, and " +
      "narration-versus-background balance. These are TECHNICAL measurements, not a judgement of how the audio sounds; never present them as listening.",
    input: z.strictObject({ productionId: uuid, startSeconds: z.number().min(0).optional(), seconds: z.number().min(0.5).max(180).optional(),
      buses: z.boolean().optional().describe("Also render narration and background separately for balance (slower). Default true.") }),
    async run(input, ctx) {
      if (!renderingAvailable()) return { ok: false, summary: "No render worker is configured (set WISNIP_EXPORT_CHROMIUM)." };
      const { production, version } = await working(ctx, input.productionId);
      const total = production.scenes.reduce((n, s) => n + s.durationInFrames, 0) / production.settings.fps;
      const start = Math.min(input.startSeconds ?? 0, Math.max(0, total - 0.5));
      const seconds = Math.min(input.seconds ?? total - start, total - start, 180);
      const only = (keep: (category: string) => boolean): Production => ({ ...structuredClone(production),
        scenes: production.scenes.map((s) => ({ ...structuredClone(s), audio: s.audio.filter((a) => keep(a.category)) })) });
      const hasNarration = production.scenes.some((s) => s.audio.some((a) => a.category === "narration"));
      const hasOther = production.scenes.some((s) => s.audio.some((a) => a.category !== "narration"));
      const report = await exclusiveRender(async () => {
        const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(400_000)]);
        const { resources, signedAssets } = await collectRenderResources(ctx.db, production, signal);
        const mix = await renderAudioPcm(production, start, seconds, resources, signedAssets, signal);
        const buses = (input.buses ?? true) && hasNarration && hasOther;
        const narration = buses ? await renderAudioPcm(only((c) => c === "narration"), start, seconds, resources, signedAssets, signal) : undefined;
        const background = buses ? await renderAudioPcm(only((c) => c !== "narration"), start, seconds, resources, signedAssets, signal) : undefined;
        return audioReport(production, start, mix, narration, background);
      });
      await observe(ctx, production, version, "audio", `Audio ${report.range.start}–${(report.range.start + report.range.duration).toFixed(1)} s: peak ${report.levels.peakDb} dBFS, ` +
        `RMS ${report.levels.rmsDb} dBFS; ${report.findings.length} finding(s)${report.findings.length ? ": " + report.findings.slice(0, 2).join(" ") : ""}`, "technical");
      return { ok: true, data: report, summary: [`Technical audio measurements (not listening) for ${report.range.start}–${(report.range.start + report.range.duration).toFixed(1)} s:`,
        `Mix peak ${report.levels.peakDb} dBFS, RMS ${report.levels.rmsDb} dBFS, ${report.levels.clippedSamples} clipped sample(s).`,
        ...report.narration.map((n) => `- ${n.id}: speech ${n.speech ? `${n.speech.start}–${n.speech.end} s` : "SILENT"} in clip ${n.clip.start}–${n.clip.end} s` +
          (n.subtitles ? `; subtitles ${n.subtitles.start}–${n.subtitles.end} s` : "; no subtitles") + (n.balanceDb !== null ? `; narration ${n.balanceDb} dB above background` : "")),
        report.findings.length ? "Findings:\n- " + report.findings.join("\n- ") : "No objective problems found (this does not establish that it sounds good)."].join("\n") };
    },
  }),
];
