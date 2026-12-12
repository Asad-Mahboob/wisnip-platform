// AI execution environment: workspace persistence and honesty labels, Interactive Timeline authoring
// through the tool layer (authorization and validation), objective audio metrics and the server-side
// narration/execution tool contracts that do not need a browser.
import { describe, expect, it } from "vitest";
import { MemoryAiStore } from "../app/ai/persistence/memory-store";
import { classifyTurn } from "../app/ai/intent";
import { authorizeCall, executeTool, ToolDenied, type AiCapability, type ToolContext } from "../app/ai/tools/registry";
import { wisnipTools } from "../app/ai/tools/index.server";
import { loadWorkspace, markPerceived, workspaceTools } from "../app/ai/tools/workspace-tools.server";
import { emptyWorkspace, liveFacts, productionDigest, readWorkspace, recordFinding, recordObservation, resolveFinding, workspaceBrief, WORKSPACE_LIMITS } from "../app/ai/workspace/workspace";
import { audioReport, envelope, levels, SAMPLE_RATE, silences } from "../app/export/audio-metrics";
import { createAudio, createProduction, createScene, type Production } from "../app/production";

function film(): Production {
  const p = createProduction("Falling", { width: 640, height: 360, fps: 30, mode: "hybrid" });
  p.scenes = [Object.assign(createScene("Intro", 90), { id: "intro" }), Object.assign(createScene("Drop", 90), { id: "drop" })];
  return p;
}

function harness(text: string, productions: Record<string, Production>) {
  const saved: Production[] = [];
  const db = {
    rpc: async (name: string, args: { p_id?: string; p_document?: Production }) => {
      if (name === "studio_load_working") {
        const latest = saved.filter((s) => s.id === args.p_id).at(-1) ?? productions[args.p_id!];
        return { data: latest ? { production: latest, version: 1 + saved.length, publishedRevision: null, versions: [] } : null, error: null };
      }
      if (name === "studio_save_v2") { saved.push(args.p_document as Production); return { data: { version: 1 + saved.length, revision: null }, error: null }; }
      return { data: null, error: { message: "unexpected rpc " + name } };
    },
    from: () => { const q: Record<string, unknown> = {}; for (const m of ["select", "in", "order", "eq", "is", "limit"]) q[m] = () => q; q.then = (r: (v: unknown) => void) => r({ data: [], error: null }); return q; },
  };
  const store = new MemoryAiStore();
  return (async () => {
    const conversation = await store.createConversation({ title: "Gravity", mode: "unified" });
    const ctx: ToolContext = { db: db as never, userId: store.userId, jobId: "job-" + Math.random(), store, signal: new AbortController().signal,
      capabilities: new Set<AiCapability>(["ai.use", "ai.agent"]), emit: () => {}, conversationId: conversation.id,
      turn: { authority: classifyTurn({ text }), humanText: text } };
    // As the assistant graph does: raw JSON arguments, authorised against the turn before running.
    const run = async (name: string, input: unknown) => {
      const { tool, input: parsed } = authorizeCall(wisnipTools(), name, JSON.stringify(input), ctx.turn!.authority, ctx.capabilities);
      return executeTool(tool, parsed, ctx);
    };
    return { ctx, run, saved, store, conversation };
  })();
}

const definition = {
  version: 1,
  variables: [{ key: "dropped", label: "Dropped", type: "boolean", default: false, viewer: true }],
  checkpoints: [{ id: "go", label: "Drop it", sceneId: "drop", frame: 30, prompt: "Drop the ball.", require: { key: "dropped", op: "eq", value: true }, outcomes: [{ id: "done", label: "Dropped" }] }],
  regions: [], routes: [], sounds: [],
};

describe("AI workspace", () => {
  it("marks observations stale when the draft changes and keeps perception labels", () => {
    const p = film();
    let ws = recordObservation(emptyWorkspace(), { productionId: p.id, version: 3, digest: productionDigest(p), kind: "execution", summary: "8 steps, all passed", perception: "technical" }, "t");
    ws = recordObservation(ws, { productionId: p.id, version: 3, digest: productionDigest(p), kind: "frames", summary: "contact sheet", perception: "not-seen" }, "t");
    expect(workspaceBrief(ws, liveFacts(p, 3))).toMatch(/o1 execution \[technical\]: 8 steps/);
    expect(workspaceBrief(ws, liveFacts(p, 3))).toMatch(/o2 frames \[not-seen\]: contact sheet/);
    expect(workspaceBrief(ws, liveFacts(p, 3))).not.toMatch(/STALE/);
    const edited = structuredClone(p); edited.scenes[0].durationInFrames = 120;
    expect(workspaceBrief(ws, liveFacts(edited, 4))).toMatch(/o1 execution \[technical\] STALE \(made on v3/);
  });

  it("bounds the workspace, keeps open findings and reads malformed state tolerantly", () => {
    let ws = emptyWorkspace();
    const first = recordFinding(ws, { severity: "major", text: "Checkpoint card hides the slider", source: "execution" }, "t");
    ws = first.workspace;
    for (let i = 0; i < WORKSPACE_LIMITS.findings + 5; i++) {
      const r = recordFinding(ws, { severity: "minor", text: "finding " + i, source: "ai" }, "t");
      ws = resolveFinding(r.workspace, r.id, "fixed", "verified by execution");
    }
    expect(ws.findings).toHaveLength(WORKSPACE_LIMITS.findings);
    expect(ws.findings.some((f) => f.id === first.id && f.status === "open")).toBe(true);
    expect(readWorkspace({ observations: [{ nope: 1 }, { id: "o1", summary: "ok" }], findings: "x", narration: { a: { seconds: "x" }, b: { seconds: 2 } } }))
      .toMatchObject({ observations: [{ id: "o1" }], findings: [], narration: { b: { seconds: 2 } } });
  });

  it("persists across turns and only upgrades to seen when a vision model received the images", async () => {
    const p = film();
    const h = await harness("Let's look at the gravity film.", { [p.id]: p });
    expect((await h.run("record_finding", { productionId: p.id, severity: "major", text: "The ball falls at constant speed" })).ok).toBe(true);
    await h.run("set_focus", { productionId: p.id, sceneId: "drop", frame: 40, note: "checkpoint pacing" });
    const ws = readWorkspace(await h.store.getWorkspace(h.conversation.id));
    expect(ws).toMatchObject({ productionId: p.id, focus: { sceneId: "drop", frame: 40 }, findings: [{ id: "f1", status: "open" }] });
    // A new job in the same conversation sees the same workspace.
    expect((await loadWorkspace({ ...h.ctx, jobId: "next" })).findings[0].text).toMatch(/constant speed/);
    // markPerceived without pending images changes nothing.
    await markPerceived(h.ctx);
    expect(readWorkspace(await h.store.getWorkspace(h.conversation.id)).observations).toHaveLength(0);
  });
});

describe("Interactive Timeline authoring through tools", () => {
  it("requires change authority; discussion stays read-only", async () => {
    const p = film();
    const discussion = await harness("What would make this film interactive?", { [p.id]: p });
    await expect(discussion.run("set_interaction", { productionId: p.id, interaction: definition })).rejects.toThrow(ToolDenied);
    // Reading and the AI's own memory remain available during discussion.
    expect((await discussion.run("get_workspace", { productionId: p.id })).ok).toBe(true);
  });

  it("validates and saves the canonical interaction, making the production an Interactive Timeline", async () => {
    const p = film(); p.settings.mode = "timeline";
    const h = await harness("Make this an interactive timeline with a checkpoint where the learner drops the ball.", { [p.id]: p });
    const bad = await h.run("set_interaction", { productionId: p.id, interaction: { ...definition, checkpoints: [{ ...definition.checkpoints[0], sceneId: "missing" }] } });
    expect(bad.ok).toBe(false);
    expect(h.saved).toHaveLength(0);
    const ok = await h.run("set_interaction", { productionId: p.id, interaction: definition });
    expect(ok.summary).toMatch(/Interactive Timeline saved/);
    expect(ok.ok).toBe(true);
    expect(h.saved.at(-1)).toMatchObject({ settings: { mode: "hybrid" }, interaction: { checkpoints: [{ id: "go" }] } });
    const brief = (await h.run("get_workspace", { productionId: p.id })).summary;
    expect(brief).toMatch(/Interactive Timeline: variables dropped; checkpoints go@drop:30/);
  });

  it("offers the execution environment tools with the right risks", () => {
    const risk = Object.fromEntries(workspaceTools.map((t) => [t.name, t.risk]));
    expect(risk).toEqual({ get_workspace: "read", set_focus: "memory", record_finding: "memory", resolve_finding: "memory",
      set_interaction: "draft", execute_production: "read", prepare_narration: "draft", listen_narration: "read", analyze_audio: "read" });
  });
});

describe("objective audio metrics", () => {
  const tone = (seconds: number, amplitude: number, offset = 0, total = seconds) => {
    const pcm = new Float32Array(Math.round(total * SAMPLE_RATE) * 2);
    for (let i = Math.round(offset * SAMPLE_RATE); i < Math.round((offset + seconds) * SAMPLE_RATE); i++) {
      const v = amplitude * Math.sin(2 * Math.PI * 220 * i / SAMPLE_RATE); pcm[2 * i] = v; pcm[2 * i + 1] = v;
    }
    return pcm;
  };

  it("measures levels, clipping and silence", () => {
    expect(levels(tone(1, 0.5)).peakDb).toBeCloseTo(-6, 0);
    expect(levels(tone(1, 1.2).map((x) => Math.max(-1, Math.min(1, x)))).clippedSamples).toBeGreaterThan(0);
    expect(silences(envelope(tone(1, 0.5, 1, 3)))).toEqual([{ start: 0, end: 1 }, { start: 2, end: 3 }]);
  });

  it("finds narration timing, cut-off, subtitle offset and masking against the timeline", () => {
    const p = film();
    p.scenes[0].audio = [createAudio({ type: "narration", text: "Watch it fall", language: "en", voice: "af_heart" }, "n1", "narration", 60)];
    p.scenes[0].subtitles = [{ id: "en", language: "en", label: "English", style: {}, cues: [{ id: "c", startFrame: 30, durationInFrames: 30, text: "Watch it fall" }] }];
    p.scenes[0].audio[0].id = "n1";
    // Speech fills the whole 2 s clip and continues to its end (cut off); background is loud.
    const narration = tone(2, 0.3, 0, 6);
    const background = tone(6, 0.25);
    const mix = narration.map((x, i) => x + background[i]);
    const report = audioReport(p, 0, mix, narration, background);
    expect(report.kind).toBe("technical");
    expect(report.narration[0]).toMatchObject({ id: "n1", speech: { start: 0, end: 2 }, onsetDelay: 0, cutOff: true });
    expect(report.findings.join(" ")).toMatch(/cut off/);
    expect(report.findings.join(" ")).toMatch(/Subtitles for n1 start late by 1 s/);
    expect(report.findings.join(" ")).toMatch(/speech may be masked/);
    const silent = audioReport(p, 0, tone(6, 0, 0, 6));
    expect(silent.findings.join(" ")).toMatch(/n1 .* is silent in its clip window/);
  });
});

describe("workspace persistence degradation", () => {
  it("keeps working in memory when the stored workspace cannot be written", async () => {
    const p = film();
    const h = await harness("Note this.", { [p.id]: p });
    h.store.saveWorkspace = async () => { throw new Error('column "workspace" does not exist'); };
    expect((await h.run("record_finding", { severity: "minor", text: "Subtitle cue 3 is late" })).ok).toBe(true);
    expect((await loadWorkspace(h.ctx)).findings[0].text).toMatch(/cue 3/);
  });
});
