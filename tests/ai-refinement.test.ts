import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ModelGateway } from "../app/ai/gateway";
import { announcesAction, buildAssistantGraph } from "../app/ai/graphs/assistant.server";
import { historyMessages } from "../app/routes/admin/ai-api";
import { applyEdits, outline, sourceHash } from "../app/ai/tools/source-tools.server";
import { diagnoseFrame, explainRuntimeError } from "../app/export/frame-diagnosis";
import { lintSceneRuntime } from "../app/ai/tools/scene-code.server";
import { builtinSkills } from "../app/ai/skills/catalog";
import { compareEvaluations, finalizeEvaluation, type ModelEvaluation } from "../app/ai/pipeline/evaluation";
import type { RuntimeEvidence } from "../app/export/render.server";
import { ModelHealth } from "../app/ai/models/router";
import { StoreCheckpointSaver } from "../app/ai/persistence/checkpointer";
import { MemoryAiStore } from "../app/ai/persistence/memory-store";
import { analyzeNarration, syncNarration } from "../app/ai/pipeline/narration-timing";
import { spokenSeconds } from "../app/ai/pipeline/timing";
import type { CompletionRequest, CompletionResult } from "../app/ai/providers/openai-compatible";
import { lintSceneRuntime } from "../app/ai/tools/scene-code.server";
import { defineTool, forModel, ToolRegistry, type AiCapability, type ToolContext } from "../app/ai/tools/registry";
import { wisnipTools } from "../app/ai/tools/index.server";
import { classifyTurn } from "../app/ai/intent";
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
  it("offers granular Studio, narration, skill, creative and memory tools within turn authority", () => {
    const everything = new Set<AiCapability>(["ai.use", "ai.agent", "ai.configure", "ai.jobs", "database.inspect", "database.cleanup", "config.manage",
      "users.manage", "audit.read", "content.publish", "resources.manage"]);
    const ask = wisnipTools().specs(classifyTurn({ text: "What is in scene 2?" }), everything).map((t) => t.name);
    const agent = wisnipTools().specs(classifyTurn({ text: "Fix the narration timing in scene 2." }), everything).map((t) => t.name);
    // Creative memory and independent review are available in any conversation; publication only when asked.
    for (const name of ["start_creative_project", "record_creative_work", "record_human_decisions", "get_creative_project", "search_library", "review_production"])
      expect(ask).toContain(name);
    for (const name of ["publish_catalogue_entry", "publish_production_revision", "set_team_role", "set_feature_flag", "execute_cleanup"]) expect(agent).not.toContain(name);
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

async function runAssistant(models: ModelDescriptor[], script: (request: CompletionRequest, model: string) => CompletionResult, tools: ToolRegistry, text = "Render scene 2 and tell me what you see.") {
  const store = new MemoryAiStore();
  const job = await store.createJob({ kind: "assistant", mode: "ask", title: "t", input: {} });
  const events: AiEvent[] = [];
  const requests: { model: string; request: CompletionRequest }[] = [];
  const gateway = new ModelGateway({ models: async () => models, connection: () => ({ baseUrl: "x", apiKey: "k" }), health: new ModelHealth(),
    completeFn: async (_c, request) => { requests.push({ model: request.model, request }); return script(request, request.model); } });
  const ctx: ToolContext = { db: {} as never, userId: store.userId, jobId: job.id, store, signal: new AbortController().signal,
    capabilities: new Set<AiCapability>(["ai.use"]), emit: (e) => events.push(e) };
  const graph = buildAssistantGraph({ gateway, tools, ctx, authority: classifyTurn({ text }) }, new StoreCheckpointSaver(store));
  const state = await graph.invoke({ messages: [{ role: "user", content: text }] } as never,
    { configurable: { thread_id: job.id } }) as { final: string };
  return { state, events, requests };
}

const renderTool = new ToolRegistry([defineTool({ name: "render_frames", description: "Render", risk: "read", capability: "ai.use", input: z.strictObject({}),
  async run() { return { ok: true, summary: "Rendered 1 frame.", images: [{ label: "scene 2 frame 10", dataUrl: RED }] }; } })]);

describe("agent execution reliability", () => {
  const all = { chat: true, tools: true, json: true, stream: true, vision: true };
  it("detects announce-only replies but not questions or reports", () => {
    expect(announcesAction("The camera is behind the moon. I'll fix the camera position now.")).toBe(true);
    expect(announcesAction("Let me patch the shader and re-render.")).toBe(true);
    expect(announcesAction("Should I fix the camera position?")).toBe(false);
    expect(announcesAction("I fixed the camera; frame 0 now shows the Moon (mean luminance 74).")).toBe(false);
  });

  it("never ends with an empty answer: an empty reply is retried, and a persistent one is explained", async () => {
    let calls = 0;
    const recovered = await runAssistant([model("m", all)], () => (++calls === 1 ? result("") : result("Scene 2 is a red field.")), renderTool);
    expect(recovered.state.final).toBe("Scene 2 is a red field.");
    expect(recovered.events.some((e) => e.type === "retry")).toBe(true);
    const silent = await runAssistant([model("m", all)], () => result(""), renderTool);
    expect(silent.state.final.trim().length).toBeGreaterThan(0);
    expect(silent.state.final).not.toBe("(no response)");
    expect(silent.requests).toHaveLength(3);
    expect(silent.state.final).toContain("after 3 consecutive attempts");
    expect(silent.events.filter(e => e.type === "retry")).toHaveLength(2);
  });

  it("resets consecutive silence after a tool call and accepts a late reply", async () => {
    let calls = 0;
    const recovered = await runAssistant([model("m", all)], () => {
      calls++;
      if (calls === 3) return result("", [{ id: "render", name: "render_frames", arguments: "{}" }]);
      return result(calls === 6 ? "Rendered the red field." : "  ");
    }, renderTool);
    expect(recovered.state.final).toBe("Rendered the red field.");
    expect(recovered.requests).toHaveLength(6);
  });

  it("an announcement without a tool call is pushed to actually act, even for read-only work", async () => {
    let acted = false;
    const { state, requests } = await runAssistant([model("m", all)], (request) => {
      if (request.messages.some((m) => m.role === "tool")) { acted = true; return result("Rendered: the frame is red."); }
      const nudged = request.messages.some((m) => m.role === "user" && typeof m.content === "string" && m.content !== "Render scene 2 and tell me what you see.");
      return nudged ? result("", [{ id: "c1", name: "render_frames", arguments: "{}" }]) : result("I'll render scene 2 now.");
    }, renderTool);
    expect(acted).toBe(true);
    expect(state.final).toBe("Rendered: the frame is red.");
    expect(requests.length).toBe(3);
  });

  it("marks truncated tool output explicitly instead of cutting it silently", () => {
    const small = { a: 1 };
    expect(forModel(small)).toBe(small);
    const big = forModel({ code: "x".repeat(60_000) }) as { OUTPUT_TRUNCATED: string; partial: string };
    expect(big.OUTPUT_TRUNCATED).toMatch(/omitted, NOT missing/);
    expect(big.partial.length).toBe(48_000);
  });

  it("keeps tool evidence across turns and drops empty replies from history", () => {
    const rows = [{ role: "user", content: "fix it", parts: [] }, { role: "assistant", content: "(no response)", parts: [] },
      { role: "assistant", content: "Fixed the camera.", parts: [{ type: "tool", tool: "patch_source", ok: true, summary: "1 edit, hash ab12" }] }] as never;
    const history = historyMessages(rows);
    expect(history).toHaveLength(2);
    expect(history[1].content).toMatch(/patch_source: ok — 1 edit/);
  });
});

describe("source tools", () => {
  const code = "import React from \"react\";\nexport default function Scene({ frame }) {\n  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 10);\n" +
    "  camera.position.set(0, 0, -5);\n  renderer.render(scene, camera);\n  return <canvas />;\n}\n";
  it("patches by unique text or by line range and refuses ambiguous edits", () => {
    expect(applyEdits(code, [{ oldText: "position.set(0, 0, -5)", newText: "position.set(0, 1, 6)" }])).toContain("position.set(0, 1, 6)");
    expect(applyEdits(code, [{ startLine: 4, endLine: 4, newText: "  camera.position.set(0, 2, 8);" }]).split("\n")[3]).toBe("  camera.position.set(0, 2, 8);");
    expect(() => applyEdits(code, [{ oldText: "camera", newText: "cam" }])).toThrow();
    expect(() => applyEdits(code, [{ oldText: "not in the file", newText: "x" }])).toThrow();
  });
  it("outlines the landmarks a visual bug usually hides in", () => {
    const kinds = outline(code).landmarks.map((l) => l.kind);
    expect(kinds).toEqual(expect.arrayContaining(["import", "export", "camera", "render-call"]));
    expect(sourceHash(code)).toHaveLength(16);
  });
});

describe("live-failure regressions", () => {
  it("rejects HTML string styles in JSX before rendering (React error #62 in scenario B)", () => {
    const problems = lintSceneRuntime(`export default () => <svg><rect style="opacity:0.15" /></svg>;`);
    expect(problems.join(" ")).toMatch(/style must be an object/);
    expect(lintSceneRuntime(`export default () => <div style={{ opacity: 0.15 }} />;`).join(" ")).not.toMatch(/style must be/);
  });
  it("rejects three.js classes that do not exist (THREE.PointsBasicMaterial in scenario B)", () => {
    const code = `import * as THREE from "three";\nexport default () => { new THREE.PointsBasicMaterial(); new THREE.PointsMaterial(); new THREE.MathUtils.clamp; return null; };`;
    const problems = lintSceneRuntime(code).join(" ");
    expect(problems).toMatch(/THREE\.PointsBasicMaterial/);
    expect(problems).not.toMatch(/THREE\.PointsMaterial\b|MathUtils/);
  });
  it("rejects methods that do not exist on a constructed three.js object (shape.close() in scenario E)", () => {
    const code = `import * as THREE from "three";\nexport default () => { const shape = new THREE.Shape(); shape.moveTo(0, 0); shape.lineTo(1, 0); shape.close();\n` +
      `const m = new THREE.Mesh(); m.position.set(0, 1, 0); m.add(new THREE.Group()); m.updateMatrixWorld();\n` +
      `const renderer = new THREE.WebGLRenderer(); renderer.setSize(1, 1); renderer.render(); renderer.dispose(); return null; };`;
    const problems = lintSceneRuntime(code).join(" ");
    expect(problems).toMatch(/shape\.close\(\)/);
    expect(problems).not.toMatch(/moveTo|lineTo|m\.add|updateMatrixWorld|position|renderer/);
    // The verified skill reference scenes must pass the runtime lint cleanly.
    for (const [, skill] of builtinSkills()) for (const [file, src] of Object.entries(skill.files))
      if (file.endsWith(".jsx")) expect(lintSceneRuntime(src), file).toEqual([]);
  });
  it("keeps a revision that renders over one that crashes, even with more reviewer complaints", () => {
    const crashed = finalizeEvaluation(null, { frames: 0, runtimeErrors: ["TypeError: x is not a constructor"], flaggedFrames: [], codeIssues: [], requirementViolations: [] });
    const rendered = finalizeEvaluation({ summary: "weak", dimensions: Object.fromEntries(["conceptual", "technical", "artistic", "experiential"]
      .map((d) => [d, { score: 3, rationale: "r" }])) as never, blocking: ["flat", "dull", "no depth", "moon hidden", "banding"].map((issue) => ({ scene: 0, issue })), scenes: [] },
      { frames: 1, runtimeErrors: [], flaggedFrames: [], codeIssues: [], requirementViolations: [] });
    expect(compareEvaluations(rendered, crashed)).toBeGreaterThan(0);
  });
  it("explains minified React errors", () => {
    expect(explainRuntimeError("Error: Minified React error #62; visit https://react.dev/errors/62 for the full message"))
      .toMatch(/style.*must be an object/);
    expect(explainRuntimeError("ReferenceError: x is not defined")).toBe("ReferenceError: x is not defined");
  });
});

describe("frame diagnosis", () => {
  const stats = (verdict: "ok" | "dark") => ({ meanLuminance: verdict === "ok" ? 90 : 1, luminanceStdDev: 1, distinctColors: 2, dominantShare: 0.9,
    edgeDensity: 0, transparentShare: 0, verdict });
  const gl = { type: "webgl2", width: 640, height: 360, cssWidth: 640, cssHeight: 360, visible: true };
  const ev = (drawCalls: number, extra: Partial<RuntimeEvidence> = {}): RuntimeEvidence => ({ drawCalls, clears: 1, shaderErrors: [], programErrors: [], canvases: [gl],
    elements: 10, svgElements: 0, ...extra });
  it("separates not drawn, drawn but invisible, shader failure and visible", () => {
    expect(diagnoseFrame(stats("dark"), ev(0))!.level).toBe("not-drawn");
    expect(diagnoseFrame(stats("dark"), ev(14))!.level).toBe("drawn-invisible");
    expect(diagnoseFrame(stats("dark"), ev(14))!.checks.join(" ")).toMatch(/Lighting/);
    expect(diagnoseFrame(stats("dark"), ev(3, { shaderErrors: ["ERROR: 0:12: 'vUv' undeclared"] }))!.level).toBe("shader-failed");
    expect(diagnoseFrame(stats("ok"), ev(5))!.level).toBe("visible");
  });
  it("makes black frames blocking in the evaluation", () => {
    const value = finalizeEvaluation(null, { frames: 1, runtimeErrors: [], codeIssues: [], requirementViolations: [],
      flaggedFrames: [{ scene: 0, verdict: "dark", frame: 0, diagnosis: "12 draw calls but black" }] });
    expect(value.verdict).toBe("blocked");
    expect(value.blocking[0].issue).toMatch(/black/);
  });
});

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

// ---------------------------------------------------------------------------
// Execution: streaming watchdog, continuation, active budget deadline, job lifecycle
// ---------------------------------------------------------------------------
import { Budget, BudgetExceeded, normalizeBudget } from "../app/ai/budget";
import { joinContinuation } from "../app/ai/gateway";
import { JobRunner, type Executor } from "../app/ai/jobs/runner";
import { complete } from "../app/ai/providers/openai-compatible";
import { ProviderError } from "../app/ai/providers/errors";

/** An SSE response that emits the given chunks with delays, then optionally hangs. */
function sse(chunks: { delay: number; text: string }[], hang: boolean) {
  const encoder = new TextEncoder();
  return async (_url: unknown, init?: RequestInit) => new Response(new ReadableStream({
    async start(controller) {
      const abort = () => controller.error(Object.assign(new Error("aborted"), { name: "AbortError" }));
      init?.signal?.addEventListener("abort", abort, { once: true });
      for (const chunk of chunks) {
        await new Promise((r) => setTimeout(r, chunk.delay));
        if (init?.signal?.aborted) return;
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: chunk.text } }] })}\n\n`));
      }
      if (!hang) { controller.enqueue(encoder.encode("data: [DONE]\n\n")); controller.close(); }
    },
  }), { headers: { "content-type": "text/event-stream" } });
}

describe("streaming watchdog and continuation", () => {
  it("keeps partial output when a stream stalls, and fails fast without a first token", async () => {
    const stalled = await complete({ baseUrl: "x", apiKey: "k", fetch: sse([{ delay: 5, text: "export default " }, { delay: 5, text: "function" }], true) as never },
      { model: "m", messages: [{ role: "user", content: "x" }], stream: true, firstTokenTimeoutMs: 500, idleTimeoutMs: 80, timeoutMs: 5000 });
    expect(stalled).toMatchObject({ content: "export default function", finishReason: "stalled" });
    await expect(complete({ baseUrl: "x", apiKey: "k", fetch: sse([], true) as never },
      { model: "m", messages: [{ role: "user", content: "x" }], stream: true, firstTokenTimeoutMs: 60, idleTimeoutMs: 60, timeoutMs: 5000 }))
      .rejects.toMatchObject({ kind: "timeout", message: expect.stringMatching(/first token/) });
    // A slow but steady stream is not cut by the idle watchdog.
    const steady = await complete({ baseUrl: "x", apiKey: "k", fetch: sse(Array.from({ length: 6 }, (_, i) => ({ delay: 40, text: String(i) })), false) as never },
      { model: "m", messages: [{ role: "user", content: "x" }], stream: true, firstTokenTimeoutMs: 100, idleTimeoutMs: 100, timeoutMs: 5000 });
    expect(steady.content).toBe("012345");
  });

  it("joins continuations without repeating overlap or re-opening a fence", () => {
    expect(joinContinuation("```jsx\nconst a = 1;\nconst b = 2", "```jsx\nconst b = 2;\n```")).toBe("```jsx\nconst a = 1;\nconst b = 2;\n```");
    expect(joinContinuation("The quick brown fox jumps", " over the dog.")).toBe("The quick brown fox jumps over the dog.");
  });

  it("continues output truncated at the token limit and charges each call", async () => {
    const parts = ["```jsx\nexport default function Scene() {\n  return <div>", "  return <div>hello</div>;\n}\n```"];
    let call = 0;
    const budget = new Budget(normalizeBudget({}), Date.now());
    const gateway = new ModelGateway({ models: async () => [model("m", { chat: true, tools: true, json: true, stream: true, vision: false })],
      connection: () => ({ baseUrl: "x", apiKey: "k" }), health: new ModelHealth(), budget,
      completeFn: async (_c, request) => {
        const i = call++;
        if (i === 1) expect(JSON.stringify(request.messages.at(-1))).toMatch(/cut off/);
        return { ...result(parts[i]), finishReason: i === 0 ? "length" : "stop" };
      } });
    const out = await gateway.complete({ purpose: "code", messages: [{ role: "user", content: "write" }], continuation: true });
    expect(out.content).toBe("```jsx\nexport default function Scene() {\n  return <div>hello</div>;\n}\n```");
    expect(out.continuations).toBe(1);
    expect(budget.usage.modelCalls).toBe(2);
    budget.dispose();
  });
});

describe("continuation failures", () => {
  it("keeps partial output when a continuation round fails or makes no progress", async () => {
    for (const second of ["throw", "empty"] as const) {
      let call = 0;
      const gateway = new ModelGateway({ models: async () => [model("m", { chat: true, tools: true, json: true, stream: true, vision: false }), model("other", { chat: true, tools: true, json: true, stream: true, vision: false })],
        connection: () => ({ baseUrl: "x", apiKey: "k" }), health: new ModelHealth(),
        completeFn: async (_c, request) => {
          const i = call++;
          if (i === 0) return { ...result("```jsx\nexport default function Scene() {"), finishReason: "length" };
          if (second === "throw") throw new ProviderError("invalid", "Provider rejected the request (400)", 400);
          return { ...result(""), finishReason: "length", model: request.model };
        } });
      const out = await gateway.complete({ purpose: "code", messages: [{ role: "user", content: "write" }], continuation: true });
      expect(out.content).toBe("```jsx\nexport default function Scene() {");
      expect(out.modelId).toBe("m"); // no fail-over that would discard the work
      expect(call).toBe(2);
    }
  });
});

describe("active budget deadline", () => {
  it("aborts in-flight work at the deadline and can be extended while running", async () => {
    const limits = normalizeBudget({ maxJobMinutes: 1 });
    const budget = new Budget(limits, Date.now() - 60_000 + 80);
    const signal = budget.signal;
    budget.extend(0.002); // +120 ms
    await new Promise((r) => setTimeout(r, 120));
    expect(signal.aborted).toBe(false);
    await new Promise((r) => setTimeout(r, 160));
    expect(signal.aborted).toBe(true);
    expect(signal.reason).toBeInstanceOf(BudgetExceeded);
    expect(() => budget.checkTime()).toThrow(BudgetExceeded);
  });
});

describe("job lifecycle", () => {
  async function waitFor(store: MemoryAiStore, id: string, status: string) {
    for (let i = 0; i < 200; i++) {
      const job = await store.getJob(id);
      if (job?.status === status) return job;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error(`Job never reached ${status}; it is ${(await store.getJob(id))?.status}`);
  }
  function setup(executor: Executor) {
    const store = new MemoryAiStore();
    const runner = new JobRunner({ workerId: "w", renewEveryMs: 20, flushEveryMs: 5, environment: () => ({ store, db: {} as never }),
      limits: async () => normalizeBudget({ maxJobMinutes: 1 }), executors: { assistant: executor } });
    return { store, runner };
  }
  const waitForAbort = (signal: AbortSignal) => new Promise<never>((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

  it("stops at the time budget as incomplete (not failed), then resumes with an extension", async () => {
    let runs = 0;
    const { store, runner } = setup(async (x) => {
      runs++;
      if (runs === 1) await waitForAbort(x.signal);
      return { status: "succeeded", result: { ok: true, remainingMs: x.budget.remainingMs } };
    });
    const job = await store.createJob({ kind: "assistant", mode: "ask", title: "t", input: {} });
    await store.updateJob(job.id, { usage: { activeMs: 60_000 - 100 } });
    runner.start(store.userId, job.id);
    const stopped = await waitFor(store, job.id, "incomplete");
    expect(stopped.error).toMatch(/budget/);
    expect((stopped.usage as { activeMs: number }).activeMs).toBeGreaterThanOrEqual(60_000);
    await runner.resume(store.userId, store, job.id, 5);
    const done = await waitFor(store, job.id, "succeeded");
    expect((done.result as { remainingMs: number }).remainingMs).toBeGreaterThan(4 * 60_000);
    expect((await store.listEvents(job.id)).some((e) => e.type === "status" && e.status === "incomplete")).toBe(true);
  });

  it("pauses at a safe point without counting paused time, and passes redirect guidance", async () => {
    let runs = 0;
    const seen: string[][] = [];
    const { store, runner } = setup(async (x) => {
      runs++;
      seen.push(x.guidance());
      if (runs === 1) await waitForAbort(x.signal);
      return { status: "succeeded", result: {} };
    });
    const job = await store.createJob({ kind: "assistant", mode: "ask", title: "t", input: {} });
    runner.start(store.userId, job.id);
    await waitFor(store, job.id, "running");
    await runner.redirect(store, job.id, "Make it interactive.");
    expect(await runner.pause(store, job.id)).toBe(true);
    const paused = await waitFor(store, job.id, "paused");
    const activeBefore = (paused.usage as { activeMs: number }).activeMs;
    await new Promise((r) => setTimeout(r, 120));
    await runner.resume(store.userId, store, job.id);
    const done = await waitFor(store, job.id, "succeeded");
    expect((done.usage as { activeMs: number }).activeMs - activeBefore).toBeLessThan(100);
    expect(seen.at(-1)).toEqual(["Make it interactive."]);
    expect((done.budget as { pauseRequested?: boolean }).pauseRequested).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Requirements contract, evaluation rules, Library term links
// ---------------------------------------------------------------------------
import { checkRequirements, defaultRequirements, describeRequirements, explicitFromText, resolveRequirements } from "../app/ai/pipeline/requirements";

import { linkTerms } from "../app/ai/pipeline/production-graph.server";

describe("requirements contract", () => {
  it("reads explicit wording conservatively", () => {
    expect(explicitFromText("An interactive simulation of diffusion, no narration and without background music")).toMatchObject(
      { productionMode: "interactive", narration: false, music: false });
    expect(explicitFromText("A cinematic narrated film with an interactive section, 2 minutes, vertical")).toMatchObject(
      { productionMode: "hybrid", narration: true, targetSeconds: 120, orientation: "portrait" });
    expect(explicitFromText("A Flow about tides")).toEqual({ contentType: "flow", purpose: "educational" });
    expect(explicitFromText("A silent 45-second film")).toMatchObject({ narration: false, music: false, targetSeconds: 45 });
  });

  it("adapts to the deliverable: a single-frame artwork is a still with no audio, research or Library", () => {
    const lunar = "Create an exceptionally beautiful cinematic illustration of the Moon over a quiet mountain landscape, as a single-frame production without narration or music.";
    const explicit = explicitFromText(lunar);
    expect(explicit).toMatchObject({ exactFrames: 1, purpose: "artistic", factual: false, narration: false, music: false, subtitles: false });
    const resolved = resolveRequirements(defaultRequirements(lunar, {}), explicit);
    expect(resolved).toMatchObject({ exactFrames: 1, productionMode: "timeline", targetSeconds: null, narration: false, music: false,
      subtitles: false, libraryEntries: false, purpose: "artistic", factual: false });
    const production = createProduction("Lunar", { fps: 30 });
    production.scenes = [createScene("Moon", 300)];
    expect(checkRequirements(resolved, production).find((c) => c.requirement === "frames")).toMatchObject({ status: "violated" });
    production.scenes[0].durationInFrames = 1;
    expect(checkRequirements(resolved, production).find((c) => c.requirement === "frames")).toMatchObject({ status: "met" });
    expect(describeRequirements(resolved)).toMatch(/SINGLE STILL IMAGE/);
  });

  it("separates purposes: anime is entertainment, explanations are educational and factual", () => {
    expect(explicitFromText("An original anime sequence: a girl races a storm across rooftops")).toMatchObject({ purpose: "entertainment", factual: false });
    expect(explicitFromText("Explain how vaccines train the immune system, a beautiful 60 second film")).toMatchObject({ purpose: "educational", targetSeconds: 60 });
    expect(explicitFromText("exactly 48 frames of rain on glass").exactFrames).toBe(48);
  });

  it("lets explicit settings override the model and removes forced audio from interactive work", () => {
    const model = defaultRequirements("x", {});
    expect(model).toMatchObject({ productionMode: "timeline", narration: true, music: true });
    const resolved = resolveRequirements(model, { productionMode: "interactive" });
    expect(resolved).toMatchObject({ productionMode: "interactive", narration: false, music: false, subtitles: false, targetSeconds: null });
    expect(resolveRequirements(model, { productionMode: "interactive", narration: true })).toMatchObject({ narration: true });
  });

  it("validates the result against the contract", () => {
    const production = narrated(["Salt dissolves."], [4]);
    const interactiveReq = resolveRequirements(defaultRequirements("x", {}), { productionMode: "interactive" });
    const checks = checkRequirements(interactiveReq, production);
    expect(checks.filter((c) => c.status === "violated").map((c) => c.requirement)).toEqual(expect.arrayContaining(["mode", "no narration", "no subtitles", "interaction"]));
    const timelineReq = defaultRequirements("x", { music: false, targetSeconds: 4 });
    expect(checkRequirements(timelineReq, production).filter((c) => c.status === "violated")).toEqual([]);
  });
});

describe("evaluation", () => {
  const judged = (score: number): ModelEvaluation => ({ summary: "s", blocking: [], scenes: [],
    dimensions: { conceptual: { score, rationale: "" }, technical: { score, rationale: "" }, artistic: { score, rationale: "" }, experiential: { score, rationale: "" } } });
  const clean = { frames: 4, runtimeErrors: [], flaggedFrames: [], codeIssues: [], requirementViolations: [] };

  it("never invents scores without evidence", () => {
    const e = finalizeEvaluation(judged(9), { ...clean, frames: 0, renderSkipped: "no renderer" });
    expect(e.dimensions.artistic).toMatchObject({ score: null, verified: false });
    expect(e.dimensions.experiential.score).toBeNull();
    expect(e.dimensions.technical.score).toBeNull();
    expect(e.dimensions.conceptual.score).toBe(9);
    expect(e.verdict).toBe("unverified");
  });

  it("turns objective evidence into blocking issues and caps the technical score", () => {
    const e = finalizeEvaluation(judged(9), { ...clean, flaggedFrames: [{ scene: 1, verdict: "blank", frame: 40 }], runtimeErrors: ["TypeError: x"] });
    expect(e.verdict).toBe("blocked");
    expect(e.dimensions.technical.score).toBe(4);
    expect(e.scenes.find((s) => s.index === 1)).toMatchObject({ acceptable: false });
    expect(finalizeEvaluation(judged(8), clean).verdict).toBe("acceptable");
    expect(finalizeEvaluation(judged(5), clean).verdict).toBe("needs-work");
  });

  it("ranks fewer blocking issues above higher scores (regression protection)", () => {
    const blockedButPretty = finalizeEvaluation(judged(9), { ...clean, runtimeErrors: ["boom"] });
    const cleanButPlain = finalizeEvaluation(judged(6), clean);
    expect(compareEvaluations(cleanButPlain, blockedButPretty)).toBeGreaterThan(0);
    expect(compareEvaluations(finalizeEvaluation(judged(8), clean), cleanButPlain)).toBeGreaterThan(0);
  });
});

describe("Library term links", () => {
  it("links whole-word, non-overlapping occurrences in order", () => {
    const id1 = "11111111-1111-4111-8111-111111111111", id2 = "22222222-2222-4222-8222-222222222222";
    expect(linkTerms("An ionic bond forms a crystal lattice.", [{ term: "crystal lattice", entryId: id2 }, { term: "Ionic bond", entryId: id1 }]))
      .toEqual({ libraryReferences: [{ entryId: id1, start: 3, end: 13 }, { entryId: id2, start: 22, end: 37 }] });
    expect(linkTerms("Bionic bonds", [{ term: "ionic bond", entryId: id1 }])).toEqual({});
  });
});

// ---------------------------------------------------------------------------
// Benchmarks and reliability routing
// ---------------------------------------------------------------------------
import { runTask, VISION_TEST_IMAGE } from "../app/ai/models/benchmark.server";
import { routeModels } from "../app/ai/models/router";
import { decodePng } from "../app/export/image-analysis.server";

describe("model benchmarks", () => {
  it("scores tasks objectively and continues long output", async () => {
    let calls = 0;
    const fake = async (_c: unknown, request: CompletionRequest): Promise<CompletionResult> => {
      calls++;
      request.onDelta?.({ text: "x" });
      const text = JSON.stringify(request.messages);
      if (text.includes("40 small")) {
        const fns = Array.from({ length: 20 }, (_, i) => `export function f${i + (calls > 1 ? 20 : 0)}() { return ${i}; }`).join("\n");
        return { ...result(calls === 1 ? "```js\n" + fns + "\n" : fns + "\n```"), finishReason: calls === 1 ? "length" : "stop" };
      }
      if (text.includes("left half")) return result("{\"left\":\"blue\",\"right\":\"yellow\",\"shape\":\"top right\"}");
      return result("no");
    };
    const long = await runTask({ baseUrl: "x", apiKey: "k" }, "m", "long-output", { completeFn: fake as never });
    expect(long).toMatchObject({ ok: true, continuations: 1, details: { functions: 40 } });
    expect(long.firstTokenMs).not.toBeNull();
    const vision = await runTask({ baseUrl: "x", apiKey: "k" }, "m", "vision", { completeFn: fake as never });
    expect(vision).toMatchObject({ ok: true, score: 10 });
    const blind = await runTask({ baseUrl: "x", apiKey: "k" }, "m", "vision", { completeFn: (async () => ({ ...result(""), usage: { promptTokens: 0, completionTokens: 0 } })) as never });
    expect(blind).toMatchObject({ ok: false, errorKind: "unsupported" });
    // Reasoning models: a round that adds nothing ends the loop instead of burning six more calls.
    let rounds = 0;
    const thinker = await runTask({ baseUrl: "x", apiKey: "k" }, "m", "long-output", { completeFn: (async () => { rounds++;
      return { ...result(rounds === 1 ? "```js\nfunction a() {}\n" : ""), finishReason: "length" }; }) as never });
    expect(thinker.ok).toBe(false);
    expect(rounds).toBe(2);
    const failing = await runTask({ baseUrl: "x", apiKey: "k" }, "m", "json", { completeFn: (async () => { throw new Error("socket hang up"); }) as never });
    expect(failing).toMatchObject({ ok: false, errorKind: "network" });
  });

  it("uses a discriminating test image (two halves and a shape), not a solid colour", () => {
    const image = decodePng(Buffer.from(VISION_TEST_IMAGE.split(",")[1], "base64"));
    const at = (x: number, y: number) => Array.from(image.pixels.slice((y * image.width + x) * image.channels, (y * image.width + x) * image.channels + 3));
    expect(at(4, 20)).toEqual([20, 60, 220]);
    expect(at(60, 28)).toEqual([240, 210, 20]);
    expect(at(48, 8)).toEqual([255, 255, 255]);
  });

  it("demotes measurably unreliable models and prefers measured fitness for the role", () => {
    const tools = { chat: true, tools: true, json: true, stream: true, vision: false };
    const a = { ...model("a", tools), reliability: { calls: 10, failures: 8, timeouts: 8, p50LatencyMs: 1000, roles: {} } };
    const b = { ...model("b", tools), reliability: { calls: 10, failures: 1, timeouts: 0, p50LatencyMs: 9000, roles: { coding: { passRate: 1, samples: 3, firstTokenMs: 900 } } } };
    const c = { ...model("c", tools), reliability: { calls: 10, failures: 0, timeouts: 0, p50LatencyMs: 500, roles: { coding: { passRate: 0, samples: 3, firstTokenMs: 400 } } } };
    expect(routeModels([a, b, c], { role: "coding" }).map((m) => m.id)).toEqual(["b", "c", "a"]);
  });
});
