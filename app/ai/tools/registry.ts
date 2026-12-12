// Typed, validated, permission-aware tools. A tool is a narrow wrapper around an existing Wisnip
// service. Models never receive credentials, SQL or arbitrary execution.
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Budget } from "../budget";
import type { AiStore } from "../persistence/store";
import type { ToolSpec } from "../providers/openai-compatible";
import type { AiEvent, ToolRisk, TurnAuthority } from "../types";
import type { ModelGateway } from "../gateway";
import type { Production } from "../../production";
import { groupOf, type ToolGroup } from "./groups";

export type AiCapability = "ai.use" | "ai.agent" | "ai.configure" | "ai.jobs" | "database.inspect" | "database.cleanup"
  | "config.manage" | "users.manage" | "audit.read" | "content.publish" | "resources.manage";

export type RenderRequest = {
  productionId?: string; production?: unknown; signal: AbortSignal;
  /** Explicit global frames; otherwise `plan` decides. */
  frames?: number[];
  plan?: "representative" | "scenes" | "transitions" | "sequence";
  sceneIds?: string[]; perScene?: number; sequence?: { start?: number; count?: number; step?: number };
  width?: number; height?: number; viewport?: "desktop" | "mobile";
  format?: "png" | "jpeg" | "webp"; quality?: number; transparent?: boolean; colorScheme?: "light" | "dark";
  subtitles?: string | null; analyze?: boolean; contactSheet?: boolean | { columns?: number }; maxFrames?: number;
  actions?: ({ type: "click"; selector: string } | { type: "fill"; selector: string; value: string } | { type: "press"; selector: string; key: string } | { type: "wait"; ms: number })[];
};
export type RenderedFrame = { frame: number; dataUrl: string; mimeType?: string;
  scene?: { index: number; id: string; name: string; frame: number }; stats?: import("../../export/image-analysis.server").FrameStats;
  runtime?: import("../../export/render.server").RuntimeEvidence; diagnosis?: import("../../export/frame-diagnosis").FrameDiagnosis | null };
export type FrameRenderer = (input: RenderRequest)
  => Promise<{ frames: RenderedFrame[]; contactSheet?: string; errors: string[]; metrics: Record<string, number> }>;

export type ToolContext = {
  db: SupabaseClient;
  userId: string;
  jobId: string;
  store: AiStore;
  signal: AbortSignal;
  capabilities: ReadonlySet<AiCapability>;
  emit: (event: AiEvent) => void;
  budget?: Budget;
  render?: FrameRenderer;
  /** Starts a durable background job owned by the same user (e.g. the production pipeline). */
  startJob?: (input: { kind: "production"; title: string; input: Record<string, unknown> }) => Promise<{ id: string }>;
  /**
   * Set while a Create-mode proposal is previewed: production changes are fully validated and
   * recorded here instead of being saved (see mutateProduction).
   */
  dryRun?: { productionId: string; before: Production; after: Production }[];
  /** Conversation the job answers (creative project memory is attached to it). */
  conversationId?: string | null;
  /**
   * The current turn: what the human authorised and their own words. Set by the assistant graph
   * before each tool runs; tools that record human decisions check it themselves.
   */
  turn?: { authority: TurnAuthority; humanText: string };
  /** Model access for tools that run their own independent model call (e.g. an unbiased review). */
  gateway?: ModelGateway;
};

/** Images a tool returns for the model to look at (rendered frames, contact sheets). Kept out of `data`. */
export type ToolImage = { label: string; dataUrl: string };
export type ToolResult = { ok: boolean; summary: string; data?: unknown; images?: ToolImage[] };

export type ToolDefinition<I = any> = {
  name: string;
  description: string;
  risk: ToolRisk;
  capability: AiCapability;
  /**
   * publication: offered only when the human asked to publish. administration: only when the human asked
   * for an administrative change. Both still require an approval card for every call.
   */
  scope?: "publication" | "administration";
  input: z.ZodType<I>;
  /** Describes the exact effect for the approval dialog. Required for sensitive and destructive tools. */
  preview?: (input: I, ctx: ToolContext) => Promise<unknown>;
  run: (input: I, ctx: ToolContext) => Promise<ToolResult>;
};

export function defineTool<I>(definition: ToolDefinition<I>): ToolDefinition<I> {
  if (/[^a-z0-9_]/.test(definition.name)) throw new Error("Invalid tool name " + definition.name);
  if ((definition.risk === "sensitive" || definition.risk === "destructive") && !definition.preview)
    throw new Error(`Tool ${definition.name} requires a preview.`);
  return definition;
}

/**
 * Whether the current turn's authority allows a tool at all. Read and memory tools are always
 * available; draft and destructive tools need a change request (destructive ones also an approval
 * card); publication and administration need the human to have asked for exactly that.
 */
export function authorityAllows(authority: TurnAuthority, tool: Pick<ToolDefinition, "risk" | "scope">): boolean {
  if (tool.scope === "publication") return authority.publish;
  if (tool.scope === "administration") return authority.administer;
  if (tool.risk === "read" || tool.risk === "memory") return true;
  return authority.change;
}

/** Sensitive and destructive tools always need the human's approval of the exact call; drafts only for legacy Create jobs. */
export function requiresApproval(risk: ToolRisk, authority?: Pick<TurnAuthority, "reviewDrafts">) {
  return risk === "sensitive" || risk === "destructive" || (risk === "draft" && !!authority?.reviewDrafts);
}

/** Tools that never require the ai.agent capability: reading and the AI's own working memory. */
const passive = (risk: ToolRisk) => risk === "read" || risk === "memory";

export class ToolRegistry {
  private tools = new Map<string, ToolDefinition>();
  constructor(definitions: ToolDefinition[]) {
    for (const tool of definitions) {
      if (this.tools.has(tool.name)) throw new Error("Duplicate tool " + tool.name);
      this.tools.set(tool.name, tool);
    }
  }
  get(name: string) { return this.tools.get(name); }
  all() { return [...this.tools.values()]; }

  /** Tools the model may see for the turn's authority and the user's capabilities. */
  available(authority: TurnAuthority, capabilities: ReadonlySet<AiCapability>) {
    return this.all().filter((tool) => authorityAllows(authority, tool) && capabilities.has(tool.capability)
      && (passive(tool.risk) || capabilities.has("ai.agent")));
  }

  /** Specifications for the model; with `groups`, only tools in those groups (see groups.ts). */
  specs(authority: TurnAuthority, capabilities: ReadonlySet<AiCapability>, groups?: ReadonlySet<ToolGroup>): ToolSpec[] {
    return this.available(authority, capabilities).filter((tool) => !groups || groups.has(groupOf(tool.name))).map((tool) => {
      const schema = z.toJSONSchema(tool.input, { target: "draft-7", unrepresentable: "any" }) as Record<string, unknown>;
      delete schema.$schema;
      const risk = passive(tool.risk) ? "" : requiresApproval(tool.risk, authority) ? " Requires human approval of this exact call." : " Changes drafts only.";
      return { name: tool.name, description: tool.description + risk, parameters: schema };
    });
  }
}

export class ToolDenied extends Error {
  constructor(message: string) { super(message); this.name = "ToolDenied"; }
}

/**
 * Validates and authorizes a call. Returns parsed input. Authorization is re-checked here even
 * though unavailable tools are never offered, because model output is untrusted.
 */
export function authorizeCall(registry: ToolRegistry, name: string, rawArguments: string, authority: TurnAuthority, capabilities: ReadonlySet<AiCapability>) {
  const tool = registry.get(name);
  if (!tool) throw new ToolDenied(`Unknown tool "${name}".`);
  if (!authorityAllows(authority, tool)) throw new ToolDenied(deniedReason(name, tool));
  if (!capabilities.has(tool.capability) || (!passive(tool.risk) && !capabilities.has("ai.agent")))
    throw new ToolDenied(`You are not authorized to use "${name}".`);
  let json: unknown;
  try { json = rawArguments.trim() ? JSON.parse(rawArguments) : {}; }
  catch { throw new ToolDenied(`Arguments for "${name}" are not valid JSON.`); }
  let parsed = tool.input.safeParse(json);
  // Observed live: models often send a nested object or array as JSON text ("interaction": "{...}").
  // Decode such values (only where the schema rejected a string) and validate again.
  if (!parsed.success && json && typeof json === "object") {
    const decoded = decodeStringifiedJson(json as Record<string, unknown>, parsed.error.issues);
    const retried = decoded ? tool.input.safeParse(decoded) : null;
    if (retried?.success) parsed = retried;
  }
  if (!parsed.success)
    throw new ToolDenied(`Invalid arguments for "${name}": ` + parsed.error.issues.slice(0, 6)
      .map((issue) => (issue.path.join(".") || "input") + " " + issue.message).join("; "));
  return { tool, input: parsed.data };
}

/** Copies `value`, JSON-decoding string values at the issue paths where a string was rejected. Null if nothing decoded. */
export function decodeStringifiedJson(value: Record<string, unknown>, issues: readonly { path: PropertyKey[]; message: string; code?: string }[]) {
  const copy = structuredClone(value);
  let changed = false;
  const visit = (holder: Record<string, unknown> | unknown[], keys: PropertyKey[]): void => {
    const [key, ...rest] = keys;
    if (key === undefined) return;
    const child = (holder as Record<PropertyKey, unknown>)[key];
    if (rest.length && child && typeof child === "object") return visit(child as Record<string, unknown>, rest);
    if (typeof child !== "string") return;
    const text = child.trim();
    if (!/^[[{]/.test(text)) return;
    try { (holder as Record<PropertyKey, unknown>)[key] = JSON.parse(text); changed = true; } catch { /* not JSON */ }
  };
  for (const issue of issues) {
    if (!/received string/.test(issue.message) && issue.code !== "invalid_type") continue;
    // A rejected string may be reported at the value itself or, for unions, at the container.
    for (let n = issue.path.length; n >= 1; n--) visit(copy, issue.path.slice(0, n));
  }
  return changed ? copy : null;
}

function deniedReason(name: string, tool: ToolDefinition) {
  if (tool.scope === "publication") return `Not executed: "${name}" publishes content, and the administrator has not asked to publish in this message. Publication happens only when they ask for it.`;
  if (tool.scope === "administration") return `Not executed: "${name}" changes administrative settings, and the administrator has not asked for that in this message.`;
  return `Not executed: "${name}" changes content, and the administrator's message did not ask for a change. ` +
    "Describe the change you propose, or call request_change_permission so they can allow it with one click.";
}

const fatalErrors = new Set(["CredentialsUnavailable", "BudgetExceeded", "AbortError"]);

/** Runs an authorized call, auditing every non-read execution. */
export async function executeTool(tool: ToolDefinition, input: unknown, ctx: ToolContext): Promise<ToolResult> {
  ctx.budget?.chargeTool();
  ctx.signal.throwIfAborted();
  let result: ToolResult;
  try {
    result = await tool.run(input, ctx);
  } catch (error) {
    // Losing the session or the job must stop the run so it can resume; ordinary failures go back to the model.
    if (ctx.signal.aborted || (error instanceof Error && fatalErrors.has(error.name))) throw error;
    result = { ok: false, summary: error instanceof Error ? error.message.slice(0, 1000) : String(error) };
  }
  if (!passive(tool.risk)) {
    await ctx.store.audit({ action: "ai.tool." + tool.name, targetType: "ai-tool", targetId: tool.name,
      summary: (result.ok ? "" : "Failed: ") + result.summary.slice(0, 500), changes: { input: truncate(input, 8000), ok: result.ok }, jobId: ctx.jobId })
      .catch((error) => console.warn("AI audit failed:", error));
  }
  return result;
}

/** Bounded JSON for model consumption and audit records. */
export function truncate(value: unknown, max = 12_000): unknown {
  const text = JSON.stringify(value) ?? "null";
  if (text.length <= max) return value;
  return { truncated: true, preview: text.slice(0, max) };
}

/**
 * Bounded tool data for the model. When data is too large, the cut is announced in plain words with
 * the exact sizes, so the model never treats omitted content (e.g. the rest of a scene's code) as absent.
 */
export function forModel(value: unknown, max = 48_000): unknown {
  const text = JSON.stringify(value) ?? "null";
  if (text.length <= max) return value;
  return { OUTPUT_TRUNCATED: `Only the first ${max} of ${text.length} characters of this result are shown; the rest was omitted, NOT missing. ` +
    "Do not draw conclusions about omitted content. For source code use read_source (paged, with line numbers), outline_source or search_source.",
    partial: text.slice(0, max) };
}

export { stableHash } from "../hash";
