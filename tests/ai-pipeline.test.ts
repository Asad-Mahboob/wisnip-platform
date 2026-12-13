import { describe, expect, it } from "vitest";
import { ModelGateway } from "../app/ai/gateway";
import { createProductionExecutor } from "../app/ai/jobs/production-executor.server";
import { JobRunner } from "../app/ai/jobs/runner";
import { ModelHealth } from "../app/ai/models/router";
import { MemoryAiStore } from "../app/ai/persistence/memory-store";
import { composeScene } from "../app/ai/pipeline/score";
import { extractCode, lintSceneRuntime, fallbackScene, type PipelineServices } from "../app/ai/pipeline/production-graph.server";
import { sceneFrames, spokenSeconds, subtitleCues } from "../app/ai/pipeline/timing";
import { checkSceneCode } from "../app/ai/tools/scene-code.server";
import type { CompletionRequest, CompletionResult } from "../app/ai/providers/openai-compatible";
import { validateProduction, type Production } from "../app/production";
import type { AiCapability } from "../app/ai/tools/registry";
import type { ModelDescriptor } from "../app/ai/types";

describe("pipeline building blocks", () => {
  it("composes a deterministic score within the scene", () => {
    const direction = { key: "D", mode: "minor" as const, tempo: 92, mood: "wonder" as const, intensity: [0.2, 0.9] };
    const a = composeScene(direction, 1, 12);
    expect(composeScene(direction, 1, 12)).toEqual(a);
    expect(a.notes.length).toBeGreaterThan(20);
    expect(a.notes.every((note) => note.startTime < 12 && note.startTime + note.duration <= 12.001 && note.frequency > 20)).toBe(true);
    expect(composeScene(direction, 0, 12).notes.length).toBeLessThan(a.notes.length);
  });

  it("fits scenes to narration and splits subtitles in order", () => {
    const text = "Sodium gives up one electron. Chlorine takes it gladly! Together they form table salt, a crystal lattice of ions.";
    // 19 words at 2.5/s, two pauses between three sentences, one clause pause.
    expect(spokenSeconds(text)).toBeCloseTo(19 / 2.5 + 2 * 0.35 + 0.15, 2);
    const frames = sceneFrames(4, text, 30);
    expect(frames).toBe(Math.round((0.3 + spokenSeconds(text) + 0.6) * 30));
    expect(sceneFrames(20, text, 30)).toBe(Math.round((0.3 + spokenSeconds(text) + 0.6 + 1.5) * 30)); // long requests keep at most a 1.5 s tail
    const cues = subtitleCues(text, frames, 30);
    expect(cues.map((c) => c.text)).toEqual(["Sodium gives up one electron.", "Chlorine takes it gladly!", "Together they form table salt, a crystal lattice of ions."]);
    for (let i = 1; i < cues.length; i++) expect(cues[i].startFrame).toBe(cues[i - 1].startFrame + cues[i - 1].durationInFrames);
    expect(cues.at(-1)!.startFrame + cues.at(-1)!.durationInFrames).toBeLessThanOrEqual(frames);
  });

  it("extracts code and produces a valid placeholder", () => {
    expect(extractCode("Here:\n```jsx\nexport default () => null;\n```")).toBe("export default () => null;");
    expect(extractCode("no code")).toBeNull();
    expect(checkSceneCode({ language: "jsx", source: fallbackScene("Ions \"and\" salt", { palette: ["#000000", "#ff0000", "#ffffff"] }) })).toEqual({ ok: true });
  });
});

// ---------------------------------------------------------------------------
// End-to-end pipeline with a scripted model and in-memory services
// ---------------------------------------------------------------------------
const goodScene = (label: string) => "```jsx\nimport React from \"react\";\nexport default function Scene({ time }) {\n" +
  `  return <div style={{ opacity: Math.min(1, time) }}>${label}</div>;\n}\n\`\`\``;

function scriptedModel(options: { badFirstCode?: boolean; failEvaluationOnce?: boolean; crashOnLibrary?: () => boolean; brokenEvaluation?: boolean; renderErrorOnce?: string }) {
  let evaluations = 0;
  let codeCalls = 0;
  const calls: string[] = [];
  const reply = (request: CompletionRequest): string => {
    const name = request.schema?.name;
    if (name) calls.push(name);
    const dims = (score: number) => ({ conceptual: { score, rationale: "r" }, technical: { score, rationale: "r" },
      artistic: { score, rationale: "r" }, experiential: { score, rationale: "r" } });
    switch (name) {
      // Deliberately always proposes a narrated timeline film: explicit wording in the request must override it.
      case "requirements": return JSON.stringify({ contentType: "flow", productionMode: "timeline", interaction: "", narration: true, music: true,
        subtitles: true, targetSeconds: 30, orientation: "landscape", language: "en", audience: "teenagers", exploration: false, libraryEntries: false,
        deliverables: ["film"], exclusions: [], constraints: [] });
      case "concepts": return JSON.stringify({ concepts: [{ name: "Electron pact", idea: "A trade between atoms", visualWorld: "Nebula", structure: "Meet, trade, lattice", risks: "" },
        { name: "Kitchen salt", idea: "From the shaker inward", visualWorld: "Macro kitchen", structure: "Zoom in", risks: "" }], chosen: 0, rationale: "Clearer causality" });
      case "research": return JSON.stringify({ topic: "Ionic bonding", facts: [
        { claim: "Sodium has one valence electron", detail: "Na: 2,8,1", confidence: "established" },
        { claim: "Chlorine has seven valence electrons", detail: "Cl: 2,8,7", confidence: "established" },
        { claim: "Salt is a molecule", detail: "NaCl molecules", confidence: "likely" },
        { claim: "NaCl forms a cubic lattice", detail: "Each ion has six neighbours", confidence: "established" }],
        misconceptions: ["Ionic compounds are discrete molecules"], safety: [], terms: [{ term: "ionic bond", definition: "Attraction between oppositely charged ions." }] });
      case "verification": return JSON.stringify({ verdicts: [{ index: 0, verdict: "correct" }, { index: 1, verdict: "correct" },
        { index: 2, verdict: "remove" }, { index: 3, verdict: "corrected", correction: "Each ion is surrounded by six of the opposite charge" }] });
      case "objectives": return JSON.stringify({ title: "The Salt Pact", summary: "How sodium and chlorine become salt.",
        objectives: ["Explain electron transfer", "Describe the NaCl lattice"] });
      case "storyboard":
        return JSON.stringify({ description: "A cinematic journey into salt.", scenes: [
          { name: "Two lonely atoms", purpose: "Meet Na and Cl", seconds: 6, visual: "Glowing atoms drift in a dark nebula", technique: "three",
            narration: "Sodium has one restless electron. Chlorine needs exactly one more.", onScreenText: ["Na", "Cl"] },
          { name: "The lattice", purpose: "Show the crystal", seconds: 8, visual: "Camera pulls back through an endless cubic lattice", technique: "shader",
            narration: "Billions of ions lock into a cube. Each one surrounded by six partners.", onScreenText: [] }] });
      case "art_direction": return JSON.stringify({ palette: ["#050816", "#ffb703", "#8ecae6"], typography: "Geometric sans", motion: "Slow dolly",
        lighting: "Rim light", continuity: "Same nebula", music: { key: "D", mode: "minor", tempo: 84, mood: "wonder", intensity: [0.3] } });
      case "resource_choice": return JSON.stringify({ reuse: [{ resourceId: "res-atom", alias: "atom-rig", usage: "Atoms in scene 1" }], create: [] });
      case "evaluation":
        evaluations++;
        if (options.brokenEvaluation) return "{\"summary\": \"truncated";
        if (options.failEvaluationOnce && evaluations === 1)
          return JSON.stringify({ summary: "Scene 2 is too flat.", dimensions: { ...dims(7), artistic: { score: 4, rationale: "flat" } }, blocking: [],
            scenes: [{ index: 0, acceptable: true, problems: [] }, { index: 1, acceptable: false, problems: ["The lattice has no depth."] }] });
        return JSON.stringify({ summary: "Clear and cinematic.", dimensions: dims(8), blocking: [],
          scenes: [{ index: 0, acceptable: true, problems: [] }, { index: 1, acceptable: true, problems: [] }] });
    }
    const prompt = JSON.stringify(request.messages);
    codeCalls++;
    calls.push(prompt.includes("failed twice") ? "code:redesign" : prompt.includes("Revise this code") ? "code:revise" : "code");
    if (options.badFirstCode && codeCalls === 1) return "```jsx\nexport default function Scene() { return fetch('/x'); }\n```";
    if (prompt.includes("SELF-PACED")) return "```jsx\nimport React, { useState } from \"react\";\nexport default function Lab() {\n  const [t, setT] = useState(20);\n" +
      "  return <label>Temperature {t}<input type=\"range\" value={t} onChange={(e) => setT(Number(e.target.value))} /></label>;\n}\n```";
    return goodScene(prompt.includes("The lattice") && prompt.includes("Scene: The lattice") ? "lattice" : "atoms");
  };
  const completeFn = async (_c: unknown, request: CompletionRequest): Promise<CompletionResult> => ({ content: reply(request), reasoning: "", toolCalls: [],
    usage: { promptTokens: 1, completionTokens: 1 }, finishReason: "stop", model: "scripted", latencyMs: 1 });
  return { completeFn, calls };
}

function memoryServices(crashOnLibrary?: () => boolean) {
  const productions = new Map<string, { production: Production; version: number }>();
  const revisions: { id: string; label: string }[] = [];
  const flows: string[] = [];
  const services: PipelineServices = {
    async listCodeResources() {
      if (crashOnLibrary?.()) throw Object.assign(new Error("session expired"), { name: "CredentialsUnavailable" });
      return [{ id: "res-atom", revisionId: "rev-atom", name: "Atom rig", kind: "character" }]; },
    async loadResource() { return null; }, // invalid document: the pipeline must skip it rather than attach it
    async createResource(resource) { return { resourceId: resource.id, revisionId: resource.revisionId }; },
    async loadProduction(id) { const p = productions.get(id); return p ? structuredClone(p) : null; },
    async saveProduction(production, expected, revision) {
      const parsed = validateProduction(production);
      if (!parsed.success) throw new Error("invalid");
      const current = productions.get(production.id);
      if ((current?.version ?? 0) !== expected) throw new Error("conflict");
      productions.set(production.id, { production: structuredClone(production), version: expected + 1 });
      if (revision) revisions.push({ id: "rev-" + revisions.length, label: revision.label });
      return { version: expected + 1, revision: revision ? revisions.at(-1)!.id : null };
    },
    async createFlowDraft(input) { flows.push(input.slug); return "flow-" + flows.length; },
  };
  return { services, productions, revisions, flows };
}

const caps = new Set<AiCapability>(["ai.use", "ai.agent"]);
const model: ModelDescriptor = { id: "scripted", providerId: "t", model: "scripted", label: "", enabled: true, declared: {},
  probe: { chat: true, tools: true, json: true, vision: true, stream: true }, roles: [], priority: 1, contextWindow: null, maxOutputTokens: null };

type FakeFrame = { frame: number; dataUrl: string; scene?: { index: number; id: string; name: string; frame: number };
  stats?: { verdict: string; meanLuminance: number }; diagnosis?: { level: string; summary: string; checks: string[] } };
function setup(options: Parameters<typeof scriptedModel>[0] & { frames?: () => FakeFrame[] } = {}, render = true) {
  const store = new MemoryAiStore();
  const script = scriptedModel(options);
  const data = memoryServices(options.crashOnLibrary);
  const renders: number[] = [];
  let renderError = options.renderErrorOnce;
  const makeRunner = (id: string) => new JobRunner({
    workerId: id, renewEveryMs: 10, flushEveryMs: 5,
    environment: () => ({ store, db: {} as never, render: render ? async (input) => {
      renders.push(1);
      const errors = renderError ? [renderError] : [];
      renderError = undefined;
      const frames = options.frames?.() ?? [{ frame: 10, dataUrl: input.actions?.length ? "data:image/jpeg;base64,BBBB" : "data:image/jpeg;base64,AAAA" }];
      return { frames: frames as never, errors, metrics: { totalMs: 1 } };
    } : undefined }),
    executors: { production: createProductionExecutor({ capabilities: () => caps, services: () => data.services,
      gateway: (x) => new ModelGateway({ models: async () => [model], connection: () => ({ baseUrl: "x", apiKey: "k" }), completeFn: script.completeFn,
        health: new ModelHealth(), budget: x.budget, emit: x.emit }) }) },
    isCredentialError: (error) => error instanceof Error && error.name === "CredentialsUnavailable",
  });
  return { store, script, data, renders, makeRunner };
}

async function settle(store: MemoryAiStore, id: string, statuses: string[]) {
  const until = Date.now() + 10_000;
  for (;;) {
    const job = await store.getJob(id);
    if (job && statuses.includes(job.status)) return job;
    if (Date.now() > until) throw new Error("stuck in " + job?.status + " " + job?.error);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const brief = { request: "A cinematic Flow on how sodium and chlorine form salt", targetSeconds: 30 };

describe("production pipeline", () => {
  it("honours an interactive, no-narration request even when the model proposes a narrated film", async () => {
    const { store, data, renders, makeRunner } = setup();
    const job = await store.createJob({ kind: "production", mode: "agent", title: "Lab", input: {
      request: "An interactive simulation where learners change the temperature and see how much salt dissolves. No narration, no music.", createFlow: false } });
    makeRunner("w1").start(store.userId, job.id);
    const done = await settle(store, job.id, ["succeeded", "failed"]);
    expect(done.error).toBeNull();
    const report = done.result as { productionId: string; mode: string; requirements: { narration: boolean; music: boolean; subtitles: boolean };
      compliance: { requirement: string; status: string }[]; flowId: string | null; complete: boolean };
    expect(report).toMatchObject({ mode: "interactive", requirements: { narration: false, music: false, subtitles: false }, flowId: null, complete: true });
    expect(report.compliance.filter((c) => c.status === "violated")).toEqual([]);
    const production = data.productions.get(report.productionId)!.production;
    expect(production.settings.mode).toBe("interactive");
    expect(production.scenes.flatMap((scene) => scene.audio)).toEqual([]);
    expect(production.scenes.flatMap((scene) => scene.subtitles)).toEqual([]);
    expect(renders).toHaveLength(3); // desktop, mobile and an interaction state
    const stages = store.events.filter((e) => e.jobId === job.id && e.type === "stage" && e.state === "skipped").map((e) => (e as { stage: string }).stage);
    expect(stages).toEqual(expect.arrayContaining(["narration", "score"]));
  });

  it("makes a single-frame artwork as a one-frame still without research, audio or a timeline", async () => {
    const { store, script, data, makeRunner } = setup();
    const job = await store.createJob({ kind: "production", mode: "agent", title: "Lunar", input: {
      request: "Create an exceptionally beautiful cinematic illustration of the Moon over a quiet mountain landscape, as a single-frame production without narration or music." } });
    makeRunner("w1").start(store.userId, job.id);
    const done = await settle(store, job.id, ["succeeded", "failed"]);
    expect(done.error).toBeNull();
    const report = done.result as { productionId: string; complete: boolean; requirements: Record<string, unknown>; compliance: { requirement: string; status: string }[] };
    expect(report.requirements).toMatchObject({ exactFrames: 1, purpose: "artistic", narration: false, music: false });
    expect(report.compliance.find((c) => c.requirement === "frames")).toMatchObject({ status: "met" });
    const production = data.productions.get(report.productionId)!.production;
    expect(production.scenes).toHaveLength(1);
    expect(production.scenes[0].durationInFrames).toBe(1);
    expect(production.scenes.flatMap((scene) => scene.audio)).toEqual([]);
    expect(script.calls).not.toContain("research");
    expect(script.calls).not.toContain("verification");
    const skipped = store.events.filter((e) => e.jobId === job.id && e.type === "stage" && e.state === "skipped").map((e) => (e as { stage: string }).stage);
    expect(skipped).toEqual(expect.arrayContaining(["research", "verify", "narration", "score", "library"]));
    const prompt = JSON.stringify(store.events.filter((e) => e.type === "stage"));
    expect(prompt).not.toMatch(/learning objectives/);
  });

  it("corrects a black frame from its diagnosis and redesigns when the same failure repeats", async () => {
    const dark: FakeFrame = { frame: 0, dataUrl: "data:image/jpeg;base64,AAAA", scene: { index: 0, id: "s", name: "Two lonely atoms", frame: 0 },
      stats: { verdict: "dark", meanLuminance: 1 }, diagnosis: { level: "drawn-invisible", summary: "12 draw call(s) happened but the image is dark", checks: ["Lighting"] } };
    const { store, script, makeRunner } = setup({ frames: () => [dark] });
    const job = await store.createJob({ kind: "production", mode: "agent", title: "Salt", input: { ...brief, createFlow: false } });
    makeRunner("w1").start(store.userId, job.id);
    const done = await settle(store, job.id, ["succeeded", "failed"]);
    expect(done.error).toBeNull();
    const codeCalls = script.calls.filter((c) => c.startsWith("code"));
    expect(codeCalls).toContain("code:revise");   // first pass: targeted fix with the diagnosis
    expect(codeCalls).toContain("code:redesign"); // same failure again: redesign instead of another patch
    const report = done.result as { complete: boolean; evaluation: { verdict: string; blocking: string[] } };
    expect(report.complete).toBe(false);          // still black: never reported as complete
    expect(report.evaluation.verdict).toBe("blocked");
  });

  it("produces a validated Studio draft, checkpoint revision and Flow draft without publishing", async () => {
    const { store, script, data, renders, makeRunner } = setup({ badFirstCode: true });
    const job = await store.createJob({ kind: "production", mode: "agent", title: "Salt", input: brief });
    makeRunner("w1").start(store.userId, job.id);
    const done = await settle(store, job.id, ["succeeded", "failed"]);
    expect(done.error).toBeNull();
    const report = done.result as { productionId: string; flowId: string; evaluation: { verdict: string; mean: number }; remainingIssues: unknown[];
      complete: boolean; concept: string; flowLink: { role: string; link: { revisionId: string } } };
    expect(report).toMatchObject({ flowId: "flow-1", evaluation: { verdict: "acceptable", mean: 8 }, remainingIssues: [], complete: true,
      concept: "Electron pact", flowLink: { role: "summary", link: { revisionId: "rev-0" } } });
    const saved = data.productions.get(report.productionId)!;
    const production = saved.production;
    expect(production.title).toBe("The Salt Pact");
    // A Flow Summary is authored once on the responsive Flow canvas (docs/flow-playback/authoring.md).
    expect(production.settings).toMatchObject({ width: 1080, height: 1350, responsive: { minAspect: 0.45, maxAspect: 1.8 } });
    expect(production.resources).toEqual([]); // the unreadable library resource was not attached
    expect(production.scenes).toHaveLength(2);
    for (const scene of production.scenes) {
      expect(checkSceneCode(scene.code!)).toEqual({ ok: true });
      expect(scene.audio.map((clip) => clip.category).sort()).toEqual(["narration", "score"]);
      expect(scene.subtitles[0].cues.length).toBeGreaterThan(0);
    }
    expect(data.revisions).toHaveLength(1);
    expect(data.revisions[0].label).toMatch(/^AI draft/);
    expect(renders).toHaveLength(1);
    expect(script.calls.filter((c) => c.startsWith("code")).length).toBe(3); // one repaired after failing validation
    const verified = await store.getArtifact<{ facts: { claim: string; detail: string }[] }>(job.id, "research", "verified");
    expect(verified!.facts.map((f) => f.claim)).not.toContain("Salt is a molecule");
    expect(verified!.facts.at(-1)!.detail).toMatch(/six of the opposite charge/);
    const stages = store.events.filter((e) => e.jobId === job.id && e.type === "stage" && e.state === "done").map((e) => (e as { stage: string }).stage);
    expect(stages).toEqual(["requirements", "research", "verify", "objectives", "concepts", "storyboard", "direction", "discover_resources", "program_scenes",
      "narration", "score", "assemble", "render", "evaluate", "finalize"]);
    // Opening narration about one second in; later scenes after a short lead.
    expect(production.scenes[0].audio.find((c) => c.category === "narration")!.startFrame).toBe(30);
    expect(production.scenes[1].audio.find((c) => c.category === "narration")!.startFrame).toBe(9);
    expect(store.auditLog.map((a) => a.action)).toEqual(["ai.pipeline.create_production", "ai.pipeline.create_flow_draft"]);
  });

  it("corrects failing scenes within the render budget and keeps scene identity", async () => {
    const { store, script, data, renders, makeRunner } = setup({ failEvaluationOnce: true });
    const job = await store.createJob({ kind: "production", mode: "agent", title: "Salt", input: brief });
    makeRunner("w1").start(store.userId, job.id);
    const done = await settle(store, job.id, ["succeeded", "failed"]);
    const report = done.result as { productionId: string; iterations: number };
    expect(report.iterations).toBe(1);
    expect(renders).toHaveLength(2);
    expect(script.calls.filter((c) => c === "code:revise")).toHaveLength(1);
    expect(data.productions.get(report.productionId)!.version).toBe(3); // create, corrected assemble, finalize
  });

  it("resumes at the interrupted stage after the worker loses its session", async () => {
    let crash = true;
    const { store, script, makeRunner } = setup({ crashOnLibrary: () => { const c = crash; crash = false; return c; } }, false);
    const job = await store.createJob({ kind: "production", mode: "agent", title: "Salt", input: brief });
    makeRunner("w1").start(store.userId, job.id);
    await settle(store, job.id, ["waiting_for_worker"]);
    expect(script.calls.filter((c) => c === "research")).toHaveLength(1);
    await makeRunner("w2").recover(store.userId, store);
    const done = await settle(store, job.id, ["succeeded", "failed"]);
    expect(done.status).toBe("succeeded");
    for (const stage of ["requirements", "research", "verification", "objectives", "concepts", "storyboard", "art_direction"])
      expect(script.calls.filter((c) => c === stage)).toHaveLength(1);
    expect((done.result as { renderSkipped: string }).renderSkipped).toMatch(/No render worker/);
  });

  it("keeps the draft when evaluation output is unusable", async () => {
    const { store, data, makeRunner } = setup({ brokenEvaluation: true });
    const job = await store.createJob({ kind: "production", mode: "agent", title: "Salt", input: brief });
    makeRunner("w1").start(store.userId, job.id);
    const done = await settle(store, job.id, ["succeeded", "failed"]);
    expect(done.status).toBe("succeeded");
    expect((done.result as { evaluation: { summary: string } }).evaluation.summary).toMatch(/unavailable/);
    expect(data.revisions).toHaveLength(1);
  });

  it("attributes runtime errors to the scene that caused them and corrects only that scene", async () => {
    const { store, script, renders, makeRunner } = setup({ renderErrorOnce: "ReferenceError: lattice is not defined\n    at Scene" });
    const job = await store.createJob({ kind: "production", mode: "agent", title: "Salt", input: brief });
    makeRunner("w1").start(store.userId, job.id);
    const done = await settle(store, job.id, ["succeeded", "failed"]);
    expect(done.status).toBe("succeeded");
    expect(renders).toHaveLength(2);
    const revisions = script.calls.filter((c) => c === "code:revise");
    expect(revisions).toHaveLength(1);
    expect((done.result as { remainingIssues: unknown[] }).remainingIssues).toEqual([]);
  });

  it("lints shader and three.js mistakes the sandbox check cannot see", () => {
    expect(lintSceneRuntime("const f = `void main(){ float r = 0xFF / 255.0; gl_FragColor = vec4(r); }`;")[0]).toMatch(/hex/);
    expect(lintSceneRuntime("const f = `void main(){ float r = 128 / 255.0; gl_FragColor = vec4(r); }`;")[0]).toMatch(/int and float/);
    expect(lintSceneRuntime("const f = `void main(){ gl_FragColor = vec4(1.0, 0.5, 0.0, 1.0); }`;")).toEqual([]);
    expect(lintSceneRuntime("scene.add(<group />);")).toHaveLength(1);
    expect(lintSceneRuntime("scene.add(new THREE.Mesh(g, m)); const c = 0xff00ff;")).toEqual([]);
  });

  it("refuses production jobs that were not started by an authorised request", async () => {
    const { store, makeRunner } = setup();
    const job = await store.createJob({ kind: "production", mode: "ask", title: "Salt", input: brief });
    makeRunner("w1").start(store.userId, job.id);
    const done = await settle(store, job.id, ["failed"]);
    expect(done.error).toMatch(/authorised request/);
  });
});
