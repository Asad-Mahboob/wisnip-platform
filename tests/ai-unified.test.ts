// Unified Wisnip AI: creative project memory (proposals vs human-approved decisions, supersession,
// verified identifiers), Library reuse search, activity indicators and the independent reviewer.
import { describe, expect, it } from "vitest";
import { activityFor, currentActivity, emptyJobView, reduceJobEvent } from "../app/ai/events";
import { ModelGateway } from "../app/ai/gateway";
import { addProposals, approveEntries, emptyProject, projectBrief, ProjectRuleError } from "../app/ai/creative/project";
import { classifyTurn } from "../app/ai/intent";
import { ModelHealth } from "../app/ai/models/router";
import { MemoryAiStore } from "../app/ai/persistence/memory-store";
import type { CompletionRequest, CompletionResult } from "../app/ai/providers/openai-compatible";
import { gatherEvidence, overallScore, productionDigest, REVIEW_DIMENSIONS, reviewProduction, type Review } from "../app/ai/review/review.server";
import { projectTools } from "../app/ai/tools/project-tools.server";
import { executeTool, type AiCapability, type ToolContext } from "../app/ai/tools/registry";
import type { AiEvent, ModelDescriptor } from "../app/ai/types";
import { createProduction, createScene } from "../app/production";

const now = "2026-12-11T00:00:00.000Z";

describe("creative project memory rules", () => {
  it("keeps proposals separate from approved decisions and supersedes instead of overwriting", () => {
    let state = emptyProject("Why the Moon shows one face");
    const first = addProposals(state, [
      { area: "science", title: "Tidal locking", content: "Tidal torque on the Moon's bulge slowed its spin until rotation period = orbital period (~27.3 d).", origin: "ai" },
      { area: "narrative", title: "The hidden face", content: "Open on the far side no human saw until 1959.", origin: "ai" }], now);
    state = first.state;
    expect(first.ids).toEqual(["d1", "d2"]);
    expect(state.entries.every((e) => e.status === "proposed")).toBe(true);
    // A decision that depends on the narrative.
    state = addProposals(state, [{ area: "art-direction", title: "Silver nocturne", content: "Grey-blue palette; the far side lit only once.", dependsOn: ["d2"], origin: "ai" }], now).state;
    state = approveEntries(state, ["d1", "d2", "d3"], { by: "human", evidence: "I approve all three." }, now).state;
    expect(state.entries.map((e) => e.status)).toEqual(["approved", "approved", "approved"]);
    // An approved decision cannot be superseded by editing; a replacement is proposed and approved.
    expect(() => addProposals(state, [{ area: "narrative", title: "x", content: "y", supersedes: "d9", origin: "ai" }], now)).toThrow(ProjectRuleError);
    state = addProposals(state, [{ area: "narrative", title: "The tidal handshake", content: "Earth and Moon as a slowing dance.", supersedes: "d2", origin: "ai" }], now).state;
    expect(state.entries.find((e) => e.id === "d2")!.status).toBe("approved"); // proposal alone changes nothing
    const result = approveEntries(state, ["d4"], { by: "human", evidence: "Go with the handshake." }, now);
    expect(result.state.entries.find((e) => e.id === "d2")!.status).toBe("superseded");
    expect(result.flagged.map((e) => e.id)).toEqual(["d3"]);
    expect(result.state.entries.find((e) => e.id === "d3")!.needsReview).toMatch(/superseded by d4/);
    const brief = projectBrief({ id: "p", title: "Moon", format: "flow", version: 3 }, result.state);
    expect(brief).toMatch(/APPROVED decisions/);
    expect(brief).toMatch(/NEEDS REVIEW/);
    expect(brief).not.toMatch(/\[d2\]/); // superseded decisions drop out of the binding list
  });
});

function fakeDb(productions: Record<string, unknown>, library: { id: string; slug: string; draft: object }[] = []) {
  const chain = (data: unknown[]) => { const q: Record<string, unknown> = {};
    for (const m of ["select", "in", "order", "eq", "is"]) q[m] = () => q;
    q.range = async () => ({ data, error: null }); return q; };
  return {
    rpc: async (name: string, args: { p_id: string }) => name === "studio_load_working"
      ? { data: productions[args.p_id] ? { production: productions[args.p_id], version: 1, publishedRevision: null, versions: [] } : null, error: null }
      : { data: null, error: { message: "unexpected rpc " + name } },
    from: () => chain(library.map((l) => ({ ...l, kind: "library", parent_id: null, position: 0, version: 1, published_id: "x", archived_at: null, updated_at: now }))),
  };
}

async function toolHarness(text: string, db: unknown = fakeDb({})) {
  const store = new MemoryAiStore();
  const conversation = await store.createConversation({ title: "Moon", mode: "unified" });
  const events: AiEvent[] = [];
  const ctx: ToolContext = { db: db as never, userId: store.userId, jobId: "job", store, signal: new AbortController().signal,
    capabilities: new Set<AiCapability>(["ai.use", "ai.agent"]), emit: (e) => events.push(e), conversationId: conversation.id,
    turn: { authority: classifyTurn({ text }), humanText: text } };
  const tool = (name: string) => projectTools.find((t) => t.name === name)!;
  const run = (name: string, input: unknown) => executeTool(tool(name), tool(name).input.parse(input), ctx);
  return { store, ctx, run, conversation, events };
}

describe("creative project tools", () => {
  it("records proposals during discussion but only records approval when the human approved in their own words", async () => {
    const discussion = await toolHarness("Let's explore why we only ever see one side of the Moon.");
    const started = await discussion.run("start_creative_project", { title: "One face", format: "flow", topic: "Tidal locking",
      proposals: [{ area: "narrative", title: "The far side", content: "Open on Luna 3's 1959 photograph." }] });
    expect(started.ok).toBe(true);
    expect((await discussion.store.getConversation(discussion.conversation.id))!.projectId).toBeTruthy();
    const refused = await discussion.run("record_human_decisions", { ids: ["d1"] });
    expect(refused).toMatchObject({ ok: false, summary: expect.stringMatching(/does not approve anything/) });

    // Same project, next turn: the human approves.
    discussion.ctx.turn = { authority: classifyTurn({ text: "I like the far side idea — go with that." }), humanText: "I like the far side idea — go with that." };
    const approved = await discussion.run("record_human_decisions", { ids: ["d1"] });
    expect(approved.ok).toBe(true);
    const project = (await discussion.store.listProjects())[0];
    expect(project.state.entries[0]).toMatchObject({ status: "approved", decision: { by: "human", evidence: expect.stringContaining("far side idea") } });
    expect(discussion.store.auditLog).toHaveLength(1);
  });

  it("refuses fabricated production and Library identifiers", async () => {
    const real = "6f1c1d2e-3a4b-4c5d-8e9f-0a1b2c3d4e5f";
    const production = createProduction("One face", { mode: "timeline", width: 1080, height: 1350, fps: 30 });
    production.id = real;
    const h = await toolHarness("Create the first scene.", fakeDb({ [real]: production }, [{ id: "11111111-1111-4111-8111-111111111111", slug: "tidal-locking", draft: { title: "Tidal locking" } }]));
    await h.run("start_creative_project", { title: "One face" });
    const fake = await h.run("record_creative_work", { productions: [{ productionId: "00000000-0000-4000-8000-000000000999", role: "summary" }] });
    expect(fake).toMatchObject({ ok: false, summary: expect.stringMatching(/does not exist/) });
    const fakeLibrary = await h.run("record_creative_work", { library: [{ concept: "Roche limit", status: "linked", entryId: "22222222-2222-4222-8222-222222222222" }] });
    expect(fakeLibrary).toMatchObject({ ok: false, summary: expect.stringMatching(/not found/) });
    const ok = await h.run("record_creative_work", { productions: [{ productionId: real, role: "summary" }],
      scenes: [{ productionId: real, name: "I · The far side", status: "implemented" }],
      library: [{ concept: "Tidal locking", status: "reuse", entryId: "11111111-1111-4111-8111-111111111111" }] });
    expect(ok.ok).toBe(true);
    const state = (await h.store.listProjects())[0].state;
    expect(state.productions[0]).toMatchObject({ productionId: real, title: "One face" });
    expect(state.scenes[0].status).toBe("implemented");
  });

  it("links a production created in the conversation to its creative project automatically", async () => {
    const { productionTools } = await import("../app/ai/tools/production-tools.server");
    const saved: unknown[] = [];
    const db = { rpc: async (name: string, args: { p_document: unknown }) => { saved.push(args.p_document);
      return name === "studio_save_v2" ? { data: { version: 1, revision: null }, error: null } : { data: null, error: { message: name } }; } };
    const h = await toolHarness("Create the Summary as a 4:5 draft.", db);
    await h.run("start_creative_project", { title: "One face", format: "flow" });
    const create = productionTools.find((t) => t.name === "create_production")!;
    const created = await executeTool(create, create.input.parse({ title: "One face — Summary", width: 1080, height: 1350,
      scenes: [{ name: "I", durationInFrames: 120 }] }), h.ctx);
    expect(created.ok).toBe(true);
    const state = (await h.store.listProjects())[0].state;
    expect(state.productions).toEqual([{ productionId: (created.data as { id: string }).id, role: "summary", title: "One face — Summary" }]);
  }, 30_000); // cold import of the production tools takes ~4 s alone and exceeds 5 s under parallel load

  it("finds existing Library entries by alias before anything is created", async () => {
    const h = await toolHarness("Find the Library concepts.", fakeDb({}, [
      { id: "11111111-1111-4111-8111-111111111111", slug: "tidal-locking", draft: { title: "Tidal locking", aliases: ["synchronous rotation", "captured rotation"], definition: "Rotation period equals orbital period." } },
      { id: "33333333-3333-4333-8333-333333333333", slug: "orbit", draft: { title: "Orbit", aliases: [], definition: "A curved path around a mass." } }]));
    const search = projectTools.find((t) => t.name === "search_library")!;
    const result = await executeTool(search, search.input.parse({ concepts: ["synchronous rotation", "Roche limit"] }), h.ctx);
    const data = result.data as { concept: string; matches: { id: string; exact: boolean }[] }[];
    expect(data[0].matches[0]).toMatchObject({ id: "11111111-1111-4111-8111-111111111111", exact: true });
    expect(data[1].matches).toHaveLength(0);
  });
});

describe("activity indicators", () => {
  it("describes work in plain language and shows the pending decision", () => {
    expect(activityFor("render_production_frames")).toMatch(/Rendering/);
    expect(activityFor("review_production")).toMatch(/independent review/);
    let view = reduceJobEvent(emptyJobView(), { type: "status", status: "running" });
    view = reduceJobEvent(view, { type: "tool.start", callId: "1", tool: "patch_source", risk: "draft", arguments: {} });
    expect(currentActivity(view)).toBe("Implementing the production");
    view = reduceJobEvent(view, { type: "approval", approvalId: "a", tool: "request_change_permission", risk: "authority", arguments: {}, preview: "" });
    expect(currentActivity(view)).toBe("Waiting for your decision");
    view = reduceJobEvent(view, { type: "authority", change: true, publish: false, administer: false, approve: false, source: "grant", basis: [] });
    expect(view.authority).toMatchObject({ change: true, source: "grant" });
  });
});

describe("independent review", () => {
  const vision = (name: string): ModelDescriptor => ({ id: name, providerId: "t", model: name, label: "", enabled: true, declared: {},
    probe: { chat: true, tools: true, json: true, stream: true, vision: name.includes("vl") }, roles: ["evaluation"], priority: 1, contextWindow: null, maxOutputTokens: null });
  const scored = (basis: "observed" | "inferred"): Review => ({ summary: "s", strengths: [], weaknesses: [], limitations: [],
    dimensions: Object.fromEntries(REVIEW_DIMENSIONS.map((d) => [d, { score: d === "interactiveExperience" ? null : 7, basis: d === "interactiveExperience" ? "not-applicable" : basis, rationale: "r" }])) as Review["dimensions"] });
  const production = () => {
    const p = createProduction("One face", { mode: "timeline", width: 1080, height: 1350, fps: 30 });
    p.scenes = [createScene("I", 300), createScene("II", 300)];
    p.scenes[0].code = { language: "jsx", source: "export default function S(){ return <svg/>; }" };
    p.scenes[1].code = { language: "jsx", source: "export default function S(){ return <svg/>; }" };
    return p;
  };

  it("never presents a visual judgement as observed when no image was inspected", async () => {
    const requests: CompletionRequest[] = [];
    const gateway = new ModelGateway({ models: async () => [vision("text-only")], connection: () => ({ baseUrl: "x", apiKey: "k" }), health: new ModelHealth(),
      completeFn: async (_c, request): Promise<CompletionResult> => { requests.push(request);
        return { content: JSON.stringify(scored("observed")), reasoning: "", toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 }, finishReason: "stop", model: "text-only", latencyMs: 1 }; } });
    const evidence = await gatherEvidence(undefined, production(), new AbortController().signal);
    const { review, sawImages } = await reviewProduction(gateway, production(), evidence, new AbortController().signal);
    expect(sawImages).toBe(false);
    expect(REVIEW_DIMENSIONS.every((d) => review.dimensions[d].basis !== "observed")).toBe(true);
    expect(review.limitations.join(" ")).toMatch(/not verified|No render worker|no rendered/i);
    // The reviewer's context is the production and evidence only — never the authoring conversation.
    const sent = JSON.stringify(requests[0].messages);
    expect(sent).toMatch(/You do not know who made this work/);
    expect(sent).not.toMatch(/Wisnip AI: a scientific/);
    expect(overallScore(review)).toBe(7);
  });

  it("describes what the learner meets, including shared scene templates", () => {
    const digest = productionDigest(production());
    expect(digest.format).toMatchObject({ mode: "timeline", size: "1080×1350", scenes: 2, totalSeconds: 20 });
    expect(digest.scenes[0].code).toMatchObject({ techniques: ["SVG"], sharedWithOtherScenes: true });
  });
});

describe("render sandbox script hashing", () => {
  it("hashes the inline runtime exactly as the HTML parser will see it (CRLF checkouts)", async () => {
    const { inlineScriptSource } = await import("../app/export/render.server");
    expect(inlineScriptSource("a();\r\nb();\rc('</script>');")).toBe("a();\nb();\nc('<\\/script>');");
  });
});
