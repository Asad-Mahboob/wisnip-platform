// Context efficiency and provider reliability: tool grouping (before/after size), use_tools, in-turn
// compaction preserving the tool-call protocol, transcript comparison, the media circuit breaker and
// the honesty of perception when media fails.
import { describe, expect, it } from "vitest";
import { compactArguments, compactToolResults, materializeImages } from "../app/ai/graphs/assistant.server";
import { ModelGateway, MediaUnavailable, isMediaFailure, mediumOf } from "../app/ai/gateway";
import { classifyTurn } from "../app/ai/intent";
import { ModelHealth } from "../app/ai/models/router";
import { perceivedTone } from "../app/ai/models/probe";
import { ProviderError, classifyHttpError } from "../app/ai/providers/errors";
import type { CompletionRequest, CompletionResult } from "../app/ai/providers/openai-compatible";
import { groupOf, selectGroups } from "../app/ai/tools/groups";
import { SUPER_ADMIN_CAPABILITIES, wisnipTools } from "../app/ai/tools/index.server";
import type { ChatMessage, ModelDescriptor } from "../app/ai/types";
import { compareTranscript } from "../app/ai/workspace/transcript";

const size = (text: string, groups?: boolean) => {
  const authority = classifyTurn({ text });
  const selected = groups ? selectGroups({ text, authority }) : undefined;
  return JSON.stringify(wisnipTools().specs(authority, SUPER_ADMIN_CAPABILITIES, selected)).length;
};

describe("tool grouping", () => {
  it("maps every registered tool to a group and keeps the change-turn tool context well below the old size", () => {
    for (const tool of wisnipTools().all()) expect(groupOf(tool.name)).toBeTruthy();
    const build = "Build a 40 second animated production about why the sky is blue.";
    const before = size(build), after = size(build, true);
    expect(after).toBeLessThan(before * 0.6);
    // Words select the groups they need.
    const narrated = selectGroups({ text: "Prepare the narration and check the subtitles", authority: classifyTurn({ text: "Prepare the narration" }) });
    expect([...narrated]).toEqual(expect.arrayContaining(["core", "audio-text"]));
    expect(selectGroups({ text: "Add a checkpoint where the learner chooses", authority: classifyTurn({ text: "Add a checkpoint" }) }).has("interaction")).toBe(true);
  });

  it("never offers release or admin tools without the matching authority", () => {
    const authority = classifyTurn({ text: "Improve the narration pacing." });
    const groups = selectGroups({ text: "publish archive cleanup feature flag", authority, requested: ["content"] });
    expect(groups.has("release")).toBe(false);
    expect(groups.has("admin")).toBe(false);
    const names = wisnipTools().specs(authority, SUPER_ADMIN_CAPABILITIES, groups).map((s) => s.name);
    expect(names).not.toContain("publish_production_revision");
    expect(names).toContain("use_tools");
  });
});

describe("in-turn compaction", () => {
  it("shortens older tool results only and keeps the call/result pairing", () => {
    const messages: ChatMessage[] = [{ role: "user", content: "go" }];
    for (let i = 0; i < 10; i++) {
      messages.push({ role: "assistant", content: "", toolCalls: [{ id: "c" + i, name: "read_source", arguments: "{}" }] });
      messages.push({ role: "tool", toolCallId: "c" + i, name: "read_source", content: JSON.stringify({ ok: true, summary: "Summary " + i, data: "x".repeat(5000) }) });
    }
    const compacted = compactToolResults(messages, 6);
    const tools = compacted.filter((m) => m.role === "tool") as Extract<ChatMessage, { role: "tool" }>[];
    expect(tools.map((t) => t.toolCallId)).toEqual(messages.filter((m) => m.role === "tool").map((m) => (m as { toolCallId: string }).toolCallId));
    expect(tools.slice(0, 4).every((t) => t.content.length < 1000 && t.content.includes("compacted"))).toBe(true);
    expect(tools.slice(4).every((t) => t.content.length > 5000)).toBe(true);
    expect(JSON.stringify(compacted).length).toBeLessThan(JSON.stringify(messages).length * 0.7);
  });

  it("shortens long values in older tool-call arguments, keeping valid JSON and ids (observed: 46k-token prompts)", () => {
    const source = "export default function S() {\n" + "  // line\n".repeat(800) + "}";
    const messages: ChatMessage[] = [{ role: "user", content: "build" }];
    for (let i = 0; i < 9; i++) {
      messages.push({ role: "assistant", content: "", toolCalls: [{ id: "u" + i, name: "update_scene", arguments: JSON.stringify({ productionId: "p", sceneId: "s" + i, code: { language: "jsx", source } }) }] });
      messages.push({ role: "tool", toolCallId: "u" + i, name: "update_scene", content: JSON.stringify({ ok: true, summary: "Updated" }) });
    }
    const compacted = compactToolResults(messages, 6);
    const calls = compacted.flatMap((m) => m.role === "assistant" ? m.toolCalls ?? [] : []);
    expect(calls.map((c) => c.id)).toEqual(messages.flatMap((m) => m.role === "assistant" ? m.toolCalls ?? [] : []).map((c) => c.id));
    for (const call of calls) expect(() => JSON.parse(call.arguments)).not.toThrow();
    expect(JSON.parse(calls[0].arguments)).toMatchObject({ productionId: "p", sceneId: "s0" });
    expect(calls[0].arguments.length).toBeLessThan(600);
    expect(calls.at(-1)!.arguments.length).toBeGreaterThan(source.length); // recent calls untouched
    expect(compactArguments("{\"a\":1}")).toBe("{\"a\":1}");
    expect(compactArguments("not json".repeat(300))).toBe("not json".repeat(300));
  });
});

describe("tool argument robustness", async () => {
  const { authorizeCall, ToolRegistry } = await import("../app/ai/tools/registry");
  const { z } = await import("zod");
  const { defineTool } = await import("../app/ai/tools/registry");
  const authority = { change: true, approve: false, publish: false, administer: false, reviewDrafts: false, basis: [] } as never;

  it("decodes nested objects and arrays sent as JSON text (observed live: create_production scenes, interaction)", () => {
    const registry = new ToolRegistry([defineTool({ name: "t", risk: "read", capability: "ai.use", description: "t",
      input: z.strictObject({ scenes: z.array(z.strictObject({ name: z.string() })), meta: z.strictObject({ n: z.number() }) }),
      async run() { return { ok: true, summary: "" }; } })]);
    const { input } = authorizeCall(registry, "t", JSON.stringify({ scenes: JSON.stringify([{ name: "A" }]), meta: "{\"n\": 2}" }), authority, new Set(["ai.use"]) as never);
    expect(input).toEqual({ scenes: [{ name: "A" }], meta: { n: 2 } });
    // A genuinely wrong value still reports the original error.
    expect(() => authorizeCall(registry, "t", JSON.stringify({ scenes: "A, B", meta: { n: 1 } }), authority, new Set(["ai.use"]) as never)).toThrow(/scenes/);
  });

  it("set_interaction accepts the definition as JSON text", () => {
    const tool = wisnipTools().get("set_interaction")!;
    expect(tool.input.safeParse({ productionId: "00000000-0000-4000-8000-000000000001", interaction: "{\"version\":1}" }).success).toBe(true);
    expect(tool.input.safeParse({ productionId: "00000000-0000-4000-8000-000000000001", interaction: { version: 1 } }).success).toBe(true);
  });
});

describe("listening and transcripts", () => {
  it("scores a transcript against the script", () => {
    expect(compareTranscript("On the Moon, a feather and a hammer fall together.", "on the moon a feather and a hammer fall together").accuracy).toBe(1);
    const r = compareTranscript("The feather and the hammer land at once.", "The feather and the hamper land once.");
    expect(r.accuracy).toBeCloseTo(0.75, 2);
    expect(r.missed).toEqual(["hammer", "at"]);
  });

  it("does not count a model that cannot hear as perception", () => {
    expect(perceivedTone("The audio clip is a pure 440 Hz sine tone.")).toBe(true);
    expect(perceivedTone("I don’t see an audio clip attached; if it is a tone, upload it.")).toBe(false);
    expect(perceivedTone("The base64 data shows a highly repetitive WAV, likely a pure tone.")).toBe(false);
  });
});

describe("media circuit breaker", () => {
  const model = (id: string, vision: boolean): ModelDescriptor => ({ id, providerId: "p", model: id, label: id, enabled: true,
    declared: { chat: true, tools: true, vision, stream: false }, probe: {}, roles: [], priority: 0 } as unknown as ModelDescriptor);
  const image: ChatMessage[] = [{ role: "user", content: [{ type: "text", text: "What is this?" }, { type: "image", url: "data:image/png;base64,AA" }] }];
  const screening = () => classifyHttpError(503, '{"error":{"message":"content safety screening is temporarily unavailable"}}', null);

  it("classifies screening outages and missing multimodal support as media failures", () => {
    expect(isMediaFailure(screening())).toBe(true);
    expect(isMediaFailure(classifyHttpError(400, "Received multimodal data but multimodal processing is not enabled.", null))).toBe(true);
    expect(isMediaFailure(new ProviderError("overloaded", "Provider overloaded: queue full", 503))).toBe(false);
    expect(mediumOf(image)).toBe("vision");
    expect(mediumOf([{ role: "user", content: [{ type: "audio", data: "AA", format: "wav" }] }])).toBe("audio");
  });

  it("opens only the media path, without retries, keeps text working and then fails fast without claiming perception", async () => {
    let calls = 0;
    const health = new ModelHealth();
    const gateway = new ModelGateway({ models: async () => [model("vl", true)], connection: () => ({ baseUrl: "x", apiKey: "k" }) as never, health,
      retry: { attempts: 3, baseDelayMs: 1, maxDelayMs: 1 },
      completeFn: async (_c, request: CompletionRequest): Promise<CompletionResult> => {
        calls++;
        if (mediumOf(request.messages)) throw screening();
        return { content: "text ok", toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 }, latencyMs: 1, model: request.model, finishReason: "stop" } as CompletionResult;
      } });
    await expect(gateway.complete({ purpose: "t", requirements: {}, messages: image })).rejects.toThrow(/screening/);
    expect(calls).toBe(1); // no retries of a failed media path
    expect(health.mediaOpenFor("vl", "vision")).toBeGreaterThan(50_000);
    expect(health.coolingDown("vl")).toBe(false); // text path untouched
    expect((await gateway.complete({ purpose: "t", requirements: {}, messages: [{ role: "user", content: "hi" }] })).content).toBe("text ok");
    await expect(gateway.complete({ purpose: "t", requirements: {}, messages: image })).rejects.toBeInstanceOf(MediaUnavailable);
    await expect(gateway.complete({ purpose: "t", requirements: {}, messages: image })).rejects.toThrow(/Nothing was perceived/);
    expect(calls).toBe(2);
  });

  it("backs off exponentially and rate-limits media requests", () => {
    let now = 0;
    const health = new ModelHealth(() => now);
    health.failMedia("m", "vision"); expect(health.mediaOpenFor("m", "vision")).toBe(60_000);
    health.failMedia("m", "vision"); expect(health.mediaOpenFor("m", "vision")).toBe(120_000);
    for (let i = 0; i < 5; i++) health.failMedia("m", "vision");
    expect(health.mediaOpenFor("m", "vision")).toBe(15 * 60_000);
    for (let i = 0; i < 12; i++) expect(health.mediaSlot(12)).toBe(0);
    expect(health.mediaSlot(12)).toBe(60_000);
    now = 60_001;
    expect(health.mediaSlot(12)).toBe(0);
  });
});

describe("observation cache", async () => {
  const { ObservationCache, observationKey } = await import("../app/ai/render/observation-cache");
  it("keys by draft digest and exact request, evicts by entries and bytes", () => {
    expect(observationKey("d1", { b: 1, a: [1, 2] })).toBe(observationKey("d1", { a: [1, 2], b: 1 }));
    expect(observationKey("d1", { a: 1 })).not.toBe(observationKey("d2", { a: 1 }));
    const cache = new ObservationCache<string>(2, 100);
    cache.set("a", "A", 10); cache.set("b", "B", 10);
    expect(cache.get("a")).toBe("A");
    cache.set("c", "C", 10); // evicts b (least recently used)
    expect(cache.get("b")).toBeUndefined();
    cache.set("big", "X", 95); // byte bound evicts the rest
    expect(cache.size).toBe(1);
  });
});

describe("teaching the AI Interactive Timelines", async () => {
  const { SkillCatalog } = await import("../app/ai/skills/catalog");
  const { lintSceneRuntime, checkSceneCode } = await import("../app/ai/tools/scene-code.server");
  const { codeIssues } = await import("../app/ai/tools/production-tools.server");
  const { createProduction, createScene } = await import("../app/production");

  it("selects the interactive-timeline skill for checkpoint and branching requests", () => {
    const selected = new SkillCatalog().select({ stage: "chat", text: "Make an interactive timeline where the learner predicts, then a checkpoint and a branch", limit: 4 });
    expect(selected.map((s) => s.slug)).toContain("interactive-timeline");
  });

  it("accepts @wisnip/interaction in Interactive Timelines only and checks written keys", () => {
    const source = `import { useInteraction } from "@wisnip/interaction";\nexport default function S() { const ix = useInteraction(); return <button onClick={() => ix.set({ g: 3, secret: 1 })}>go</button>; }`;
    expect(checkSceneCode({ language: "jsx", source }, []).ok).toBe(true);
    expect(lintSceneRuntime(source, "timeline").join(" ")).toMatch(/only in Interactive Timelines/);
    expect(lintSceneRuntime(source, "hybrid").join(" ")).not.toMatch(/Interactive Timelines/);
    const p = createProduction("T", { width: 640, height: 360, fps: 30, mode: "hybrid" });
    p.scenes = [Object.assign(createScene("A", 60), { id: "a", code: { language: "jsx" as const, source } })];
    p.interaction = { version: 1, variables: [{ key: "g", label: "g", type: "number", default: 9.8, min: 1, max: 30, viewer: false }],
      checkpoints: [], regions: [], routes: [], sounds: [] } as never;
    const issues = codeIssues(p).join(" ");
    expect(issues).toMatch(/"g", which is not viewer-writable/);
    expect(issues).toMatch(/"secret", which is not a declared variable/);
    // A region whose scene never writes its keys gives the viewer no control (observed live: claimed working via `set`).
    p.interaction!.variables.push({ key: "air", label: "Air", type: "number", default: 1, min: 0, max: 1, viewer: true } as never);
    p.interaction!.regions.push({ id: "r", label: "Air control", sceneId: "a", startFrame: 0, durationInFrames: 30, keys: ["air", "g"] } as never);
    const regionIssues = codeIssues(p).filter((i) => i.includes("region"));
    expect(regionIssues).toHaveLength(1);
    expect(regionIssues[0]).toMatch(/change air in scene A.*never writes it/);
    // Positional calls do nothing (observed live: an unsatisfiable checkpoint); ordinary Maps are not flagged.
    p.scenes[0].code!.source = `import { useInteraction } from "@wisnip/interaction";\nexport default function S() { const ix = useInteraction(); const colors = new Map(); colors.set("a", 1);\n` +
      `return <button onClick={() => { ix.set("air", 0); ix.submit("cp"); }}>go</button>; }`;
    const positional = codeIssues(p).filter((i) => i.includes("wrong signature"));
    expect(positional).toHaveLength(2);
    expect(positional.join(" ")).not.toMatch(/colors/);
  });
});

describe("live benchmark follow-ups", () => {
  it("marks an explicit 'don't change anything' as restrained (no permission card)", () => {
    const a = classifyTurn({ text: "Don't change anything yet — just test it as a viewer would and tell me the weakest point." });
    expect(a).toMatchObject({ change: false, restrained: true });
    expect(classifyTurn({ text: "What would make the opening stronger?" }).restrained).toBeUndefined();
  });

  it("shortens old call arguments even when there are few tool results", () => {
    const big = JSON.stringify({ productionId: "p", source: "x".repeat(5000) });
    const messages: ChatMessage[] = [{ role: "user", content: "go" }];
    for (let i = 0; i < 3; i++) {
      messages.push({ role: "assistant", content: "", toolCalls: [{ id: "k" + i, name: "patch_source", arguments: big }] });
      messages.push({ role: "tool", toolCallId: "k" + i, name: "patch_source", content: "{\"ok\":true,\"summary\":\"ok\"}" });
    }
    const calls = compactToolResults(messages, 6).flatMap((m) => m.role === "assistant" ? m.toolCalls ?? [] : []);
    expect(calls.map((c) => c.arguments.length < 600)).toEqual([true, false, false]);
  });
});

describe("images are shown for one step", () => {
  it("attaches images until the model has answered them, then returns to text (main model)", async () => {
    const ctx = { store: { getArtifact: async () => null }, jobId: "j" } as never;
    const withImage: ChatMessage[] = [{ role: "user", content: "render it" },
      { role: "user", content: [{ type: "text", text: "Rendered images" }, { type: "image", url: "data:image/png;base64,AAAA" }] }];
    expect((await materializeImages(withImage, ctx)).images).toBe(1);
    const answered = await materializeImages([...withImage, { role: "assistant", content: "The title is clipped on the left." }], ctx);
    expect(answered.images).toBe(0);
    expect(JSON.stringify(answered.messages)).toMatch(/shown to you in an earlier step/);
  });
});
