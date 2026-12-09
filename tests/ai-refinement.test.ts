import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ModelGateway } from "../app/ai/gateway";
import { buildAssistantGraph } from "../app/ai/graphs/assistant.server";
import { ModelHealth } from "../app/ai/models/router";
import { StoreCheckpointSaver } from "../app/ai/persistence/checkpointer";
import { MemoryAiStore } from "../app/ai/persistence/memory-store";
import { analyzeNarration, syncNarration } from "../app/ai/pipeline/narration-timing";
import { spokenSeconds } from "../app/ai/pipeline/timing";
import type { CompletionRequest, CompletionResult } from "../app/ai/providers/openai-compatible";
import { lintSceneRuntime } from "../app/ai/tools/scene-code.server";
import { defineTool, ToolRegistry, type AiCapability, type ToolContext } from "../app/ai/tools/registry";
import { wisnipTools } from "../app/ai/tools/index.server";
import type { AiEvent, ModelDescriptor } from "../app/ai/types";
import { createAudio, createProduction, createScene } from "../app/production";

const fps = 30;
function narrated(texts: string[], sceneSeconds: number[], start = 15) {
  const production = createProduction("Salt", { fps });
  production.scenes = texts.map((text, i) => {
    const scene = createScene("S" + (i + 1), Math.round(sceneSeconds[i] * fps));
    const clip = createAudio({ type: "narration", text, language: "en", voice: "am_onyx" }, "Narration", "narration", scene.durationInFrames - start);
    clip.startFrame = start;
    scene.audio = [clip];
    scene.subtitles = [{ id: "t" + i, language: "en", label: "EN", style: {}, cues: [{ id: "c" + i, text, startFrame: start, durationInFrames: 30 }] }];
    return scene;
  });
  return production;
}

describe("narration timing", () => {
  it("prefers measured durations and reports overruns, long tails and the opening delay", () => {
    const production = narrated(["Salt seems to vanish in water.", "But every ion is still there, surrounded by water molecules."], [3, 12]);
    const firstClip = production.scenes[0].audio[0].id;
    const report = analyzeNarration(production, new Map([[firstClip, 4.2]]));
    expect(report.openingSeconds).toBeCloseTo(0.5);
    expect(report.clips[0]).toMatchObject({ durationSource: "measured", speechSeconds: 4.2 });
    expect(report.clips[0].status).toEqual(expect.arrayContaining(["overruns", "early-start"]));
    expect(report.clips[1].durationSource).toBe("estimated");
    expect(report.clips[1].status).toContain("long-tail");
    expect(report.issues.join(" ")).toMatch(/estimated durations/);
  });

  it("extends scenes for measured speech, opens at one second, trims idle tails and retimes cues — never speeding speech", () => {
    const production = narrated(["Salt seems to vanish in water.", "But every ion is still there."], [3, 12]);
    const [a, b] = production.scenes.map((s) => s.audio[0].id);
    const measured = new Map([[a, 4.2], [b, 2.0]]);
    const { production: synced, changes } = syncNarration(production, measured);
    const [s1, s2] = synced.scenes;
    expect(s1.audio[0].startFrame).toBe(30);
    expect(s1.audio[0].durationInFrames).toBeGreaterThanOrEqual(Math.ceil(4.2 * fps));
    expect(s1.durationInFrames).toBe(30 + Math.ceil(4.2 * fps) + 1 + 18);
    expect(s2.durationInFrames).toBe(15 + Math.ceil(2.0 * fps) + 1 + 18);
    expect(s1.subtitles[0].cues[0].startFrame).toBe(30);
    expect(changes.join("\n")).toMatch(/opening narration moved/);
    expect(changes.join("\n")).toMatch(/idle tail trimmed/);
    expect(analyzeNarration(synced, measured).clips.every((clip) => clip.status.includes("fits"))).toBe(true);
    // Idempotent: a second sync makes no further changes.
    expect(syncNarration(synced, measured).changes).toEqual([]);
  });

  it("estimates natural speech including pauses", () => {
    expect(spokenSeconds("One two three four five.")).toBeCloseTo(2, 1);
    expect(spokenSeconds("One, two. Three; four. Five.")).toBeGreaterThan(spokenSeconds("One two three four five"));
  });
});

describe("runtime lint", () => {
  it("catches renderer recreation per frame, removed APIs and wall-clock motion in timeline scenes", () => {
    const perFrame = `useLayoutEffect(() => { const r = new THREE.WebGLRenderer(); return () => r.dispose(); }, [width, height, frame]);`;
    expect(lintSceneRuntime(perFrame).join()).toMatch(/re-runs every frame/);
    const once = `useLayoutEffect(() => { const r = new THREE.WebGLRenderer(); }, [width, height]); useLayoutEffect(() => { s.r.render(a, b); }, [frame]);`;
    expect(lintSceneRuntime(once)).toEqual([]);
    expect(lintSceneRuntime("const g = new THREE.Geometry();").join()).toMatch(/BufferGeometry/);
    expect(lintSceneRuntime("const c = new THREE.Clock();").join()).toMatch(/wall-clock/);
    expect(lintSceneRuntime("requestAnimationFrame(loop)").join()).toMatch(/requestAnimationFrame/);
    expect(lintSceneRuntime("requestAnimationFrame(loop)", "interactive")).toEqual([]);
    expect(lintSceneRuntime("const f = `uniform mat4 projectionMatrix; void main(){ gl_Position = vec4(0.0); }`;").join()).toMatch(/built-ins/);
  });
});

describe("tool surface", () => {
  it("offers granular Studio, narration, skill and creative tools with mode boundaries", () => {
    const everything = new Set<AiCapability>(["ai.use", "ai.agent", "ai.configure", "ai.jobs", "database.inspect", "database.cleanup", "config.manage",
      "users.manage", "audit.read", "content.publish", "resources.manage"]);
    const ask = wisnipTools().specs("ask", everything).map((t) => t.name);
    const agent = wisnipTools().specs("agent", everything).map((t) => t.name);
    for (const name of ["get_scene_details", "inspect_narration", "get_studio_state", "list_revisions", "list_skills", "load_skill", "read_skill_file",
      "search_creative_references", "render_production_frames"]) expect(ask).toContain(name);
    for (const name of ["sync_narration_timing", "update_audio_clip", "update_subtitle_cue", "update_layer", "add_layer", "restore_revision",
      "propose_skill_update", "propose_creative_reference"]) { expect(ask).not.toContain(name); expect(agent).toContain(name); }
    // Approval, activation and enabling are human-only: no tool exists for them.
    expect(agent.some((name) => /approve|activate|enable|decide/.test(name))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Assistant visual perception and loop detection (scripted models)
// ---------------------------------------------------------------------------
const model = (name: string, probe: ModelDescriptor["probe"]): ModelDescriptor => ({ id: name, providerId: "test", model: name, label: "", enabled: true,
  declared: {}, probe, roles: [], priority: 100, contextWindow: null, maxOutputTokens: null });
const result = (content: string, toolCalls: CompletionResult["toolCalls"] = [], name = "m"): CompletionResult => ({
  content, reasoning: "", toolCalls, usage: { promptTokens: 1, completionTokens: 1 }, finishReason: "stop", model: name, latencyMs: 1 });
const RED = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC";

async function runAssistant(models: ModelDescriptor[], script: (request: CompletionRequest, model: string) => CompletionResult, tools: ToolRegistry) {
  const store = new MemoryAiStore();
  const job = await store.createJob({ kind: "assistant", mode: "ask", title: "t", input: {} });
  const events: AiEvent[] = [];
  const requests: { model: string; request: CompletionRequest }[] = [];
  const gateway = new ModelGateway({ models: async () => models, connection: () => ({ baseUrl: "x", apiKey: "k" }), health: new ModelHealth(),
    completeFn: async (_c, request) => { requests.push({ model: request.model, request }); return script(request, request.model); } });
  const ctx: ToolContext = { db: {} as never, userId: store.userId, jobId: job.id, store, signal: new AbortController().signal,
    capabilities: new Set<AiCapability>(["ai.use"]), emit: (e) => events.push(e) };
  const graph = buildAssistantGraph({ gateway, tools, ctx, mode: "ask" }, new StoreCheckpointSaver(store));
  const state = await graph.invoke({ messages: [{ role: "user", content: "Render scene 2 and tell me what you see." }] } as never,
    { configurable: { thread_id: job.id } }) as { final: string };
  return { state, events, requests };
}

const renderTool = new ToolRegistry([defineTool({ name: "render_frames", description: "Render", risk: "read", capability: "ai.use", input: z.strictObject({}),
  async run() { return { ok: true, summary: "Rendered 1 frame.", images: [{ label: "scene 2 frame 10", dataUrl: RED }] }; } })]);

describe("assistant visual perception", () => {
  it("shows rendered images to a vision-capable model after the tool result", async () => {
    const tools = { chat: true, tools: true, json: true, stream: true };
    const { state, requests } = await runAssistant([model("text", { ...tools, vision: false }), model("eyes", { ...tools, vision: true })], (request) => {
      const imageMessage = request.messages.find((m) => m.role === "user" && Array.isArray(m.content) && m.content.some((p) => p.type === "image"));
      if (!request.messages.some((m) => m.role === "tool")) return result("", [{ id: "c1", name: "render_frames", arguments: "{}" }]);
      return result(imageMessage ? "I can see a solid red frame." : "No image");
    }, renderTool);
    const final = requests.at(-1)!;
    expect(final.model).toBe("eyes");
    const parts = final.request.messages.flatMap((m) => m.role === "user" && Array.isArray(m.content) ? m.content : []);
    expect(parts.some((p) => p.type === "image" && p.url === RED)).toBe(true);
    // Tool result precedes the image message (tool-call protocol order).
    const roles = final.request.messages.map((m) => m.role);
    expect(roles.lastIndexOf("tool")).toBeLessThan(roles.lastIndexOf("user"));
    expect(state.final).toBe("I can see a solid red frame.");
  });

  it("uses a vision model's description when no model supports both tools and vision, and says so", async () => {
    const { state, requests } = await runAssistant([model("text", { chat: true, tools: true, json: true, stream: true, vision: false }),
      model("eyes-only", { chat: true, tools: false, json: false, stream: false, vision: true })], (request, name) => {
      if (name === "eyes-only") return result("Frame 1: a uniform red field with no subject.", [], name);
      if (!request.messages.some((m) => m.role === "tool")) return result("", [{ id: "c1", name: "render_frames", arguments: "{}" }]);
      const text = JSON.stringify(request.messages.at(-1));
      return result(text.includes("described by a vision model") && text.includes("uniform red") ? "Described: red field." : "missing");
    }, renderTool);
    expect(requests.some((r) => r.model === "eyes-only")).toBe(true);
    expect(state.final).toBe("Described: red field.");
  });

  it("stops repeating identical read calls and gives up after repeated no-progress", async () => {
    let calls = 0;
    const lookup = new ToolRegistry([defineTool({ name: "inspect", description: "Read", risk: "read", capability: "ai.use", input: z.strictObject({ id: z.string() }),
      async run() { calls++; return { ok: true, summary: "same" }; } })]);
    const { state, requests } = await runAssistant([model("loop", { chat: true, tools: true, json: true, stream: true, vision: false })],
      () => result("", [{ id: "x" + Math.random(), name: "inspect", arguments: "{\"id\":\"p1\"}" }]), lookup);
    expect(calls).toBe(2); // the third identical call is refused instead of executed
    expect(state.final).toMatch(/no new information/);
    expect(requests.length).toBeLessThan(8);
  });
});
