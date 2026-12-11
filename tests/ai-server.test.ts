import { describe, expect, it } from "vitest";
import { sanitizeContext } from "../app/ai/context";
import { providerConnection } from "../app/ai/server/runtime.server";
import { rememberCredential, hasCredential, forgetCredential } from "../app/ai/jobs/credentials.server";
import { resumeInput } from "../app/ai/jobs/assistant-executor.server";
import { MemoryAiStore } from "../app/ai/persistence/memory-store";
import { stableHash } from "../app/ai/tools/registry";
import type { JobExecution } from "../app/ai/jobs/runner";

describe("page context sanitizing", () => {
  it("keeps structural identifiers and drops sensitive data", () => {
    const context = sanitizeContext({
      path: "/admin/studio?id=abc-123&token=secret&email=a@b.co&item=9", title: "Editing for jane@example.com\u0000",
      entity: { type: "production", id: "abc-123", label: "Salt" },
      selection: [{ type: "scene", id: "s1" }, { type: "scene", id: "bad id!" }, { type: "<script>", id: "x" }],
      body: "full document", password: "x",
    });
    expect(context).toEqual({ path: "/admin/studio?id=abc-123&item=9", title: "Editing for [email]",
      entity: { type: "production", id: "abc-123", label: "Salt" }, selection: [{ type: "scene", id: "s1", label: undefined }] });
    expect(sanitizeContext({ path: "/profile" })).toBeNull();
    expect(sanitizeContext({ path: "https://evil.test/admin" })).toMatchObject({ path: "/admin" });
    expect(sanitizeContext("nope")).toBeNull();
  });

  it("keeps a validated Studio context and tells the assistant about unsaved edits", async () => {
    const id = "6f1c1d2e-3a4b-4c5d-8e9f-0a1b2c3d4e5f";
    const context = sanitizeContext({ path: "/admin/studio?id=" + id,
      studio: { productionId: id, sceneId: "scene_1", sceneName: "Lattice\u0000 for a@b.co", unsaved: true, mode: "timeline", code: "secret source" } });
    expect(context?.studio).toEqual({ productionId: id, sceneId: "scene_1", sceneName: "Lattice  for [email]", unsaved: true, savedVersion: undefined, mode: "timeline" });
    expect(sanitizeContext({ path: "/admin", studio: { productionId: "not-a-uuid", unsaved: true } })?.studio).toBeUndefined();
    const { systemPrompt } = await import("../app/ai/graphs/assistant.server");
    const { classifyTurn } = await import("../app/ai/intent");
    const authority = classifyTurn({ text: "Improve the lighting." });
    expect(systemPrompt(authority, context)).toMatch(/UNSAVED edits/);
    expect(systemPrompt(authority, { path: "/admin", studio: { productionId: id, unsaved: false } })).toMatch(/reload Studio/);
    expect(systemPrompt(authority, null)).toMatch(/you may change drafts/);
    expect(systemPrompt(classifyTurn({ text: "Why does ice float?" }), null)).toMatch(/no content changes/);
  });
});

describe("provider credentials", () => {
  const provider = { baseUrl: "https://integrate.api.nvidia.com/v1/", apiKeyEnv: "NVIDIA_API_KEY", enabled: true };
  it("reads only *_API_KEY variables and allows a base URL override", () => {
    expect(providerConnection(provider, { NVIDIA_API_KEY: "k" })).toEqual({ baseUrl: "https://integrate.api.nvidia.com/v1", apiKey: "k" });
    expect(providerConnection(provider, { NVIDIA_API_KEY: "k", NVIDIA_BASE_URL: "http://localhost:8000/v1" })?.baseUrl).toBe("http://localhost:8000/v1");
    expect(providerConnection({ ...provider, apiKeyEnv: "SUPABASE_SERVICE_ROLE" }, { SUPABASE_SERVICE_ROLE: "x" })).toBeNull();
    expect(providerConnection({ ...provider, apiKeyEnv: "DATABASE_URL" }, { DATABASE_URL: "x" })).toBeNull();
    expect(providerConnection(provider, {})).toBeNull();
    expect(providerConnection({ ...provider, enabled: false }, { NVIDIA_API_KEY: "k" })).toBeNull();
    expect(providerConnection({ ...provider, baseUrl: "http://evil.test/v1" }, { NVIDIA_API_KEY: "k" })).toBeNull();
  });

  it("holds delegated tokens in memory and rejects expired ones", () => {
    const user = crypto.randomUUID();
    rememberCredential(user, "t1", Math.floor(Date.now() / 1000) + 3600);
    expect(hasCredential(user)).toBe(true);
    rememberCredential(user, "older", Math.floor(Date.now() / 1000) + 60);
    expect(hasCredential(user, 120_000)).toBe(true); // an older token never replaces a fresher one
    forgetCredential(user);
    rememberCredential(user, "expired", Math.floor(Date.now() / 1000) - 10);
    expect(hasCredential(user)).toBe(false);
  });
});

describe("approval resume", () => {
  it("uses each decision once and only for the exact pending request", async () => {
    const store = new MemoryAiStore();
    const job = await store.createJob({ kind: "assistant", mode: "agent", title: "t", input: {} });
    const x = { store, job } as unknown as JobExecution;
    const request = { kind: "approval" as const, callId: "c", tool: "publish_it", risk: "sensitive" as const, arguments: { id: "p1" },
      preview: {}, argumentsHash: stableHash({ id: "p1" }) };
    expect(await resumeInput(x, request)).toEqual({ reRequest: request });
    const approval = await store.createApproval({ jobId: job.id, tool: "publish_it", risk: "sensitive", arguments: { id: "p1" }, preview: {} });
    expect(await resumeInput(x, request)).toEqual({ reRequest: request }); // still pending
    await store.decideApproval(approval.id, true, "");
    expect(await resumeInput(x, { ...request, arguments: { id: "p2" }, argumentsHash: stableHash({ id: "p2" }) })).toHaveProperty("reRequest");
    expect(await resumeInput(x, request)).toHaveProperty("command");
    expect(await resumeInput(x, request)).toEqual({ reRequest: request }); // consumed
  });
});
