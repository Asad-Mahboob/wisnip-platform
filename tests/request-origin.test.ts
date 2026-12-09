import { afterEach, describe, expect, it, vi } from "vitest";
import { allowedActionHosts } from "../app/lib/application-origin.mjs";
import { validatedMutationOrigin } from "../app/lib/request-origin.server";
import { action as publicMutation } from "../app/routes/public/action";
import { action as login } from "../app/routes/login";
import { action as logout } from "../app/routes/logout";
import { action as studio } from "../app/routes/admin/studio-api";
import { action as catalogue } from "../app/routes/admin/catalogue";
import { action as exports } from "../app/routes/admin/export-api";
import { action as media } from "../app/routes/admin/media-api";
import { action as narration } from "../app/routes/admin/narration-api";
import { action as review } from "../app/routes/admin/production-review";
import { action as productions } from "../app/routes/admin/productions";
import { action as resources } from "../app/routes/admin/resources";
import { action as team } from "../app/routes/admin/team";
import { createProduction } from "../app/production";

const mocks = vi.hoisted(() => ({
  insert: vi.fn().mockResolvedValue({ error: null }),
  upsert: vi.fn().mockResolvedValue({ error: null }),
  from: vi.fn(),
  rpc: vi.fn().mockResolvedValue({ data: 2, error: null }),
  capability: vi.fn(),
  visitor: vi.fn(),
  signIn: vi.fn().mockResolvedValue({ data: { url: "https://auth.example.test/authorize" } }),
  signOut: vi.fn().mockResolvedValue({ error: null }),
}));

vi.mock("../app/lib/admin.server", () => {
  const session = async () => ({
    user: { id: "e23390ff-7719-4d75-b6ca-0fd461333b21" },
    headers: new Headers(),
    supabase: { from: mocks.from, rpc: mocks.rpc },
    superAdmin: true,
  });
  return { requireAdmin: session, requireProductionStaff: session, requireStaffCapability: mocks.capability };
});

vi.mock("../app/public/data.server", async importOriginal => ({
  ...await importOriginal<typeof import("../app/public/data.server")>(),
  requireVisitor: mocks.visitor,
}));

vi.mock("../app/lib/supabase.server", () => ({
  publicConfig: () => ({ configured: true }),
  serverSupabase: () => ({
    headers: new Headers(),
    supabase: { auth: { signInWithOAuth: mocks.signIn, signOut: mocks.signOut } },
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

function post(url: string, origin?: string, fields: Record<string, string> = {}, extra?: HeadersInit) {
  const headers = new Headers(extra);
  if (origin !== undefined) headers.set("Origin", origin);
  return new Request(url, { method: "POST", headers, body: new URLSearchParams(fields) });
}

describe("shared request origin policy", () => {
  it("gives the framework only the exact deployment host and optional port", () => {
    expect(allowedActionHosts("https://wisnip.example:8443")).toEqual(["wisnip.example:8443"]);
    expect(allowedActionHosts("https://*.example")).toEqual([]);
    expect(allowedActionHosts("http://localhost:5173")).toEqual([]);
  });

  it.each([5173, 3000])("accepts only the exact loopback origin serving port %i", port => {
    vi.stubEnv("APP_ORIGIN", "http://localhost:5173");
    const origin = "http://localhost:" + port;
    expect(validatedMutationOrigin(post(origin + "/public-action", origin))).toBe(origin);
    expect(validatedMutationOrigin(post(origin, "http://localhost:4000"))).toBeNull();
    expect(validatedMutationOrigin(post(origin, "http://127.0.0.1:" + port))).toBeNull();
  });

  it("uses the configured browser-facing origin behind a proxy", () => {
    vi.stubEnv("APP_ORIGIN", "https://wisnip.example");
    const backend = "http://localhost:3000/admin/studio-api";
    const spoofed = { Forwarded: "proto=https;host=other.example", "X-Forwarded-Host": "other.example", "X-Forwarded-Proto": "https" };
    expect(validatedMutationOrigin(post(backend, "https://wisnip.example", {}, spoofed))).toBe("https://wisnip.example");
    for (const origin of ["https://other.example", "http://localhost:3000", "http://wisnip.example",
      "https://wisnip.example:3000", "https://wisnip.example.attacker.test", "null", undefined,
      "https://wisnip.example, https://other.example", "https://wisnip.example/"]) {
      expect(validatedMutationOrigin(post(backend, origin, {}, spoofed))).toBeNull();
    }
  });

  it("requires a valid deployment origin outside loopback", () => {
    vi.stubEnv("APP_ORIGIN", "");
    expect(validatedMutationOrigin(post("http://localhost:3000", "http://localhost:3000"))).toBe("http://localhost:3000");
    expect(validatedMutationOrigin(post("https://wisnip.example", "https://wisnip.example"))).toBeNull();
    vi.stubEnv("APP_ORIGIN", "http://localhost:5173");
    expect(validatedMutationOrigin(post("https://wisnip.example", "http://localhost:5173"))).toBeNull();
    vi.stubEnv("APP_ORIGIN", "https://wisnip.example/dashboard");
    expect(validatedMutationOrigin(post("https://wisnip.example", "https://wisnip.example"))).toBeNull();
  });
});

describe("mutation boundaries", () => {
  const origin = "http://localhost:3000";
  const target = "e23390ff-7719-4d75-b6ca-0fd461333b21";
  const actionArgs = (request: Request) => ({ request } as Parameters<typeof publicMutation>[0]);

  it.each([
    ["like", { target }, "wisnip_reactions"],
    ["follow", { target }, "wisnip_follows"],
    ["settings", { appearance: "dark" }, "wisnip_profiles"],
  ] as const)("lets %s reach the visitor check and its scoped mutation", async (intent, fields, table) => {
    vi.stubEnv("APP_ORIGIN", "http://localhost:5173");
    mocks.from.mockReturnValue({ insert: mocks.insert, upsert: mocks.upsert });
    mocks.visitor.mockResolvedValue({ user: { id: target }, headers: new Headers(), supabase: { from: mocks.from } });
    const result = await publicMutation(actionArgs(post(origin + "/public-action", origin, { intent, ...fields })));
    expect(result.data).toEqual({ ok: true });
    expect(mocks.visitor).toHaveBeenCalledOnce();
    expect(mocks.from).toHaveBeenCalledWith(table);
  });

  it("rejects a cross-origin public mutation before authenticating or writing", async () => {
    vi.stubEnv("APP_ORIGIN", "http://localhost:5173");
    const result = await publicMutation(actionArgs(post(origin + "/public-action", "http://localhost:5173", { intent: "settings" })));
    expect(result.init?.status).toBe(403);
    expect(mocks.visitor).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("uses the validated origin for OAuth and rejects cross-origin sign-in and sign-out", async () => {
    vi.stubEnv("APP_ORIGIN", "http://localhost:5173");
    await login({ request: post(origin + "/auth/login", origin, { next: "/flow" }) });
    expect(mocks.signIn).toHaveBeenCalledWith(expect.objectContaining({
      options: expect.objectContaining({ redirectTo: origin + "/auth/callback" }),
    }));
    await expect(login({ request: post(origin + "/auth/login", "https://other.example") })).rejects.toMatchObject({ status: 403 });
    await expect(logout({ request: post(origin + "/auth/logout") })).rejects.toMatchObject({ status: 403 });
    expect(mocks.signIn).toHaveBeenCalledOnce();
    expect(mocks.signOut).not.toHaveBeenCalled();
    await logout({ request: post(origin + "/auth/logout", origin) });
    expect(mocks.signOut).toHaveBeenCalledOnce();
  });

  it.each([
    ["catalogue", catalogue], ["export", exports], ["media", media],
    ["narration", narration], ["review", review], ["productions", productions],
    ["resources", resources], ["studio", studio], ["team", team],
  ] as const)("rejects cross-origin and missing-origin %s mutations before writing", async (_, action) => {
    vi.stubEnv("APP_ORIGIN", "https://wisnip.example");
    for (const source of ["https://wrong.example", undefined]) {
      const request = post(origin + "/admin", source, {}, { "X-Forwarded-Host": "wrong.example" });
      const result = await Promise.resolve().then(() => action({ request, params: { section: "flow", id: target } } as never)).catch(error => error);
      expect(result instanceof Response ? result.status : result?.init?.status).toBe(403);
    }
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["http://localhost:5173", origin],
    ["https://wisnip.example", "https://wisnip.example"],
  ])("saves Studio drafts with APP_ORIGIN=%s", async (configured, source) => {
    vi.stubEnv("APP_ORIGIN", configured);
    const production = createProduction();
    const request = new Request(origin + "/admin/studio-api", {
      method: "POST",
      headers: { Origin: source, "Content-Type": "application/json" },
      body: JSON.stringify({ production, expected: 1, label: null }),
    });
    mocks.rpc.mockResolvedValueOnce({ data: { version: 2, revision: null, deduplicated: false, unchanged: false }, error: null });
    const response = await studio({ request } as Parameters<typeof studio>[0]);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ version: 2 });
    expect(mocks.capability).toHaveBeenCalledWith(expect.anything(), "edit");
    expect(mocks.rpc).toHaveBeenCalledWith("studio_save_v2", expect.objectContaining({ p_expected: 1, p_label: null }));
  });

  it("falls back to the original save function before the revision lifecycle migration", async () => {
    vi.stubEnv("APP_ORIGIN", "http://localhost:5173");
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "missing" } });
    const request = new Request(origin + "/admin/studio-api", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ production: createProduction(), expected: 1, label: null }),
    });
    const response = await studio({ request } as Parameters<typeof studio>[0]);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ version: 2 });
    expect(mocks.rpc).toHaveBeenLastCalledWith("studio_save", expect.objectContaining({ p_expected: 1 }));
  });
});
