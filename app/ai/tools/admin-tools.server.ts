// Analytics, diagnostics, database, permission and configuration tools.
import { z } from "zod";
import { teamRoles } from "../../lib/team-permissions";
import { defineTool } from "./registry";

const cleanupCategories = ["duplicate-production-revisions", "expired-production-checkpoints", "duplicate-resource-revisions",
  "stale-autosaves", "expired-ai-artifacts", "expired-ai-checkpoints", "unreferenced-media", "unused-resources"] as const;

async function count(query: PromiseLike<{ count: number | null; error: unknown }>) {
  const { count, error } = await query;
  return error ? null : count ?? 0;
}

export const adminTools = [
  defineTool({
    name: "platform_analytics", risk: "read", capability: "ai.use",
    description: "Aggregate platform counts: catalogue entries by kind and status, productions, resources, discussions, reactions and watch history.",
    input: z.strictObject({}),
    async run(_input, ctx) {
      const { data: entries, error } = await ctx.db.from("catalogue_entries").select("kind,published_id,archived_at").limit(10_000);
      if (error) throw new Error(error.message);
      const catalogue: Record<string, { draft: number; published: number; archived: number }> = {};
      for (const row of entries ?? []) {
        const bucket = catalogue[row.kind] ??= { draft: 0, published: 0, archived: 0 };
        bucket[row.archived_at ? "archived" : row.published_id ? "published" : "draft"]++;
      }
      const [productions, resources, posts, reactions, history] = await Promise.all([
        count(ctx.db.from("productions").select("id", { count: "exact", head: true }).is("archived_at", null)),
        count(ctx.db.from("resources").select("id", { count: "exact", head: true }).is("archived_at", null)),
        count(ctx.db.from("wisnip_posts").select("id", { count: "exact", head: true })),
        count(ctx.db.from("wisnip_reactions").select("user_id", { count: "exact", head: true })),
        count(ctx.db.from("wisnip_flow_history").select("user_id", { count: "exact", head: true })),
      ]);
      return { ok: true, summary: "Platform analytics collected.", data: { catalogue, productions, resources, discussions: posts, reactions, flowHistory: history } };
    },
  }),
  defineTool({
    name: "system_diagnostics", risk: "read", capability: "database.inspect",
    description: "Database size, revision and duplicate statistics, AI storage, rendering and encoding configuration.",
    input: z.strictObject({}),
    async run(_input, ctx) {
      const { data, error } = await ctx.db.rpc("admin_db_overview");
      return { ok: !error, summary: error ? "Diagnostics unavailable: " + error.message : "Diagnostics collected.",
        data: { database: data, renderer: !!process.env.WISNIP_EXPORT_CHROMIUM, encoder: !!process.env.WISNIP_EXPORT_FFMPEG,
          node: process.version, uptimeSeconds: Math.round(process.uptime()), memoryMb: Math.round(process.memoryUsage().rss / 1048576) } };
    },
  }),
  defineTool({
    name: "preview_cleanup", risk: "read", capability: "database.inspect",
    description: "Dry-run a cleanup category: affected records, reasons and recoverable bytes. Returns a token required to execute.",
    input: z.strictObject({ category: z.enum(cleanupCategories), limit: z.int().min(1).max(2000).default(500) }),
    async run(input, ctx) {
      const { data, error } = await ctx.db.rpc("admin_cleanup_preview", { p_category: input.category, p_limit: input.limit });
      if (error) throw new Error(error.message);
      const preview = data as { count: number; bytes: number; token: string; items: unknown[] };
      return { ok: true, summary: `${preview.count} item(s), ${preview.bytes} bytes recoverable.`, data: { ...preview, items: preview.items.slice(0, 50) } };
    },
  }),
  defineTool({
    name: "execute_cleanup", risk: "destructive", capability: "database.cleanup", scope: "administration",
    description: "Execute a previewed cleanup. The database re-derives candidates and refuses if they changed since the preview.",
    input: z.strictObject({ category: z.enum(cleanupCategories), token: z.string().regex(/^[0-9a-f]{32}$/), limit: z.int().min(1).max(2000).default(500) }),
    async preview(input, ctx) {
      const { data } = await ctx.db.rpc("admin_cleanup_preview", { p_category: input.category, p_limit: input.limit });
      const preview = data as { count: number; bytes: number; token: string; items: unknown[] } | null;
      return { category: input.category, items: preview?.count, bytes: preview?.bytes, tokenMatches: preview?.token === input.token,
        sample: preview?.items.slice(0, 20) };
    },
    async run(input, ctx) {
      const { data, error } = await ctx.db.rpc("admin_cleanup_execute", { p_category: input.category, p_token: input.token,
        p_confirmation: input.category, p_limit: input.limit });
      if (error) throw new Error(error.message);
      return { ok: true, summary: `Removed ${(data as { deleted: number }).deleted} item(s).`, data };
    },
  }),
  defineTool({
    name: "recent_audit_events", risk: "read", capability: "audit.read",
    description: "Read recent audit log entries, optionally filtered by action prefix.",
    input: z.strictObject({ actionPrefix: z.string().regex(/^[a-z0-9_.:-]{1,60}$/).optional(), limit: z.int().min(1).max(100).default(30) }),
    async run(input, ctx) {
      let query = ctx.db.from("wisnip_audit_log").select("action,target_type,target_id,summary,source,created_at").order("created_at", { ascending: false }).limit(input.limit);
      if (input.actionPrefix) query = query.like("action", input.actionPrefix + "%");
      const { data, error } = await query;
      if (error) throw new Error(error.message);
      return { ok: true, summary: `${data.length} audit event(s).`, data };
    },
  }),
  defineTool({
    name: "set_team_role", risk: "sensitive", capability: "users.manage", scope: "administration",
    description: "Grant or revoke a production team role (creator, editor, reviewer, publisher) for an account id.",
    input: z.strictObject({ userId: z.uuid(), role: z.enum(teamRoles), grant: z.boolean() }),
    async preview(input) {
      return { account: input.userId, role: input.role, change: input.grant ? "grant" : "revoke" };
    },
    async run(input, ctx) {
      const { error } = input.grant
        ? await ctx.db.from("wisnip_team_roles").insert({ user_id: input.userId, role: input.role })
        : await ctx.db.from("wisnip_team_roles").delete().eq("user_id", input.userId).eq("role", input.role);
      if (error && !(input.grant && error.code === "23505")) throw new Error(error.message);
      return { ok: true, summary: `${input.grant ? "Granted" : "Revoked"} ${input.role}.` };
    },
  }),
  defineTool({
    name: "set_feature_flag", risk: "sensitive", capability: "config.manage", scope: "administration",
    description: "Enable or disable a platform feature flag.",
    input: z.strictObject({ flag: z.string().regex(/^[a-z][a-z0-9_.-]{1,60}$/), enabled: z.boolean() }),
    async preview(input, ctx) {
      const { data } = await ctx.db.from("wisnip_platform_config").select("value").eq("key", "flags").maybeSingle();
      return { flag: input.flag, from: (data?.value as Record<string, unknown> | undefined)?.[input.flag] ?? null, to: input.enabled };
    },
    async run(input, ctx) {
      const { data, error } = await ctx.db.from("wisnip_platform_config").select("value,updated_at").eq("key", "flags").maybeSingle();
      if (error) throw new Error(error.message);
      const value = { ...(data?.value as Record<string, unknown> ?? {}), [input.flag]: input.enabled };
      const saved = await ctx.db.rpc("admin_set_config", { p_key: "flags", p_value: value, p_expected: data?.updated_at ?? null });
      if (saved.error) throw new Error(saved.error.message);
      return { ok: true, summary: `Flag ${input.flag} ${input.enabled ? "enabled" : "disabled"}.` };
    },
  }),
];
