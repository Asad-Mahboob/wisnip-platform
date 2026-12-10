import { Form, data, useNavigation } from "react-router";
import { z } from "zod";
import type { Route } from "./+types/configuration";
import { requireAdmin } from "../../lib/admin.server";
import { adminError, MIGRATION_NOTICE, schemaMissing } from "../../lib/admin-ops.server";
import { validatedMutationOrigin } from "../../lib/request-origin.server";
import { formatDate } from "../../lib/format";
import { normalizeBudget } from "../../ai/budget";
import { adminButton, adminInput, adminPage, adminPrimary, adminSurface, Notice, PageHeading, Status } from "../../components/admin/management-ui";

type ConfigRow = { key: string; value: Record<string, unknown>; description: string | null; updated_at: string; updated_by: string | null };

export async function loader({ request, context }: Route.LoaderArgs) {
  const { supabase, headers } = await requireAdmin(request, context);
  headers.set("Cache-Control", "private, no-store");
  const { data: rows, error } = await supabase.from("wisnip_platform_config").select("key,value,description,updated_at,updated_by").order("key");
  if (error) return data({ config: {} as Record<string, ConfigRow>, error: schemaMissing(error) ? MIGRATION_NOTICE : "Unable to load configuration." }, { headers });
  return data({ config: Object.fromEntries(((rows ?? []) as ConfigRow[]).map((row) => [row.key, row])), error: null }, { headers });
}

const keys = ["maintenance", "flags", "ai.budgets", "retention"] as const;
const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

export async function action({ request, context }: Route.ActionArgs) {
  const { supabase, headers } = await requireAdmin(request, context);
  if (!validatedMutationOrigin(request)) throw new Response("Invalid origin", { status: 403, headers });
  const form = Object.fromEntries(await request.formData()) as Record<string, string>;
  const key = z.enum(keys).safeParse(form.key);
  if (!key.success) return data({ error: "Unknown configuration.", ok: null }, { status: 400, headers });
  let value: Record<string, unknown>;
  try {
    switch (key.data) {
      case "maintenance": {
        const enabled = form.enabled === "on";
        if (enabled && form.confirm !== "maintenance") return data({ error: "Type “maintenance” to enable public maintenance mode.", ok: null }, { status: 400, headers });
        value = { enabled, message: z.string().max(500).parse(form.message ?? "") };
        break;
      }
      case "flags":
        value = Object.fromEntries(Object.entries(form).filter(([name]) => name.startsWith("flag:")).map(([name, v]) => [name.slice(5), v === "on"]));
        for (const name of (form.flagNames ?? "").split(",").filter(Boolean)) if (!(name in value)) value[name] = false;
        break;
      case "ai.budgets":
        value = normalizeBudget({ maxModelCallsPerJob: Number(form.maxModelCallsPerJob), maxToolCallsPerJob: Number(form.maxToolCallsPerJob),
          maxRenderIterations: Number(form.maxRenderIterations), maxJobMinutes: Number(form.maxJobMinutes),
          maxConcurrentJobs: Number(form.maxConcurrentJobs), maxOutputTokens: Number(form.maxOutputTokens) });
        break;
      case "retention":
        value = {
          productionCheckpoints: { keepLatest: int(1, 1000).parse(form.keepLatest), maxAgeDays: int(0, 3650).parse(form.checkpointDays) },
          autosaves: { maxAgeDays: int(0, 3650).parse(form.autosaveDays) },
          aiArtifacts: { maxAgeDays: int(0, 3650).parse(form.artifactDays) },
          aiCheckpoints: { maxAgeDays: int(0, 3650).parse(form.aiCheckpointDays) },
          auditLog: { maxAgeDays: 0 },
        };
        break;
    }
  } catch {
    return data({ error: "Check the values and try again.", ok: null }, { status: 400, headers });
  }
  const { error } = await supabase.rpc("admin_set_config", { p_key: key.data, p_value: value, p_expected: form.expected || null });
  if (error) return data({ error: adminError(error, "Unable to save configuration."), ok: null }, { status: 409, headers });
  return data({ error: null, ok: "Saved." }, { headers });
}

function Section({ row, title, description, children }: { row?: ConfigRow; title: string; description: string; children: React.ReactNode }) {
  return <Form method="post" className={adminSurface + " grid gap-3 p-4"}>
    <div className="flex flex-wrap items-start justify-between gap-2"><div><h2 className="font-semibold">{title}</h2><p className="text-sm text-muted">{description}</p></div>
      {row && <span className="text-xs text-muted">Updated {formatDate(row.updated_at)}</span>}</div>
    <input type="hidden" name="key" value={row?.key ?? ""} />
    <input type="hidden" name="expected" value={row?.updated_at ?? ""} />
    {children}
  </Form>;
}

export default function Configuration({ loaderData, actionData }: Route.ComponentProps) {
  const { config, error } = loaderData;
  const busy = useNavigation().state !== "idle";
  const maintenance = config.maintenance?.value as { enabled?: boolean; message?: string } | undefined;
  const flags = (config.flags?.value ?? {}) as unknown as Record<string, boolean>;
  const budgets = normalizeBudget((config["ai.budgets"]?.value ?? {}) as Record<string, unknown>);
  const retention = (config.retention?.value ?? {}) as { productionCheckpoints?: { keepLatest?: number; maxAgeDays?: number };
    autosaves?: { maxAgeDays?: number }; aiArtifacts?: { maxAgeDays?: number }; aiCheckpoints?: { maxAgeDays?: number } };
  const number = (name: string, label: string, value: number, min: number, max: number) =>
    <label className="grid gap-1 text-sm">{label}<input className={adminInput} type="number" name={name} defaultValue={value} min={min} max={max} required /></label>;
  return <section className={adminPage}>
    <PageHeading title="Configuration" description="Platform-wide switches, AI budgets and retention. Changes are versioned against concurrent edits and audited." />
    {error && <Notice>{error}</Notice>}
    {actionData?.error && <Notice>{actionData.error}</Notice>}
    {actionData?.ok && <p role="status" className="mb-3 text-sm text-accent">{actionData.ok}</p>}
    {!error && <div className="grid gap-4 xl:grid-cols-2">
      <Section row={config.maintenance} title="Maintenance mode" description="Shows a maintenance notice on the public site. Administration stays available.">
        <p><Status tone={maintenance?.enabled ? "warning" : "positive"}>{maintenance?.enabled ? "Public site in maintenance" : "Public site live"}</Status></p>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="enabled" defaultChecked={!!maintenance?.enabled} /> Enable maintenance mode</label>
        <label className="grid gap-1 text-sm">Message<textarea className={adminInput} name="message" defaultValue={maintenance?.message ?? ""} maxLength={500} rows={2} /></label>
        <label className="grid gap-1 text-sm">To enable, type <code>maintenance</code><input className={adminInput} name="confirm" autoComplete="off" /></label>
        <button className={adminPrimary + " justify-self-start"} disabled={busy}>Save maintenance</button>
      </Section>
      <Section row={config.flags} title="Feature flags" description="Turn platform features on or off without a deployment.">
        <input type="hidden" name="flagNames" value={Object.keys(flags).join(",")} />
        <div className="grid gap-2 sm:grid-cols-2">{Object.entries(flags).map(([name, on]) =>
          <label key={name} className="flex items-center gap-2 text-sm"><input type="checkbox" name={"flag:" + name} defaultChecked={on} /><code>{name}</code></label>)}</div>
        <button className={adminPrimary + " justify-self-start"} disabled={busy}>Save flags</button>
      </Section>
      <Section row={config["ai.budgets"]} title="AI budgets" description="Hard limits per job. Jobs stop cleanly when a limit is reached; values are clamped to safe ranges.">
        <div className="grid gap-3 sm:grid-cols-3">
          {number("maxModelCallsPerJob", "Model calls per job", budgets.maxModelCallsPerJob, 1, 500)}
          {number("maxToolCallsPerJob", "Tool calls per job", budgets.maxToolCallsPerJob, 1, 500)}
          {number("maxRenderIterations", "Render iterations", budgets.maxRenderIterations, 0, 10)}
          {number("maxJobMinutes", "Minutes per job", budgets.maxJobMinutes, 1, 240)}
          {number("maxConcurrentJobs", "Concurrent jobs per worker", budgets.maxConcurrentJobs, 1, 8)}
          {number("maxOutputTokens", "Output tokens per call", budgets.maxOutputTokens, 256, 32768)}
        </div>
        <button className={adminPrimary + " justify-self-start"} disabled={busy}>Save budgets</button>
      </Section>
      <Section row={config.retention} title="Retention" description="Used by cleanup previews in Database and storage. Published, reviewed and referenced items are always protected. 0 disables age-based cleanup.">
        <div className="grid gap-3 sm:grid-cols-3">
          {number("keepLatest", "Checkpoints kept per production", retention.productionCheckpoints?.keepLatest ?? 20, 1, 1000)}
          {number("checkpointDays", "Checkpoint age (days)", retention.productionCheckpoints?.maxAgeDays ?? 30, 0, 3650)}
          {number("autosaveDays", "Autosave age (days)", retention.autosaves?.maxAgeDays ?? 30, 0, 3650)}
          {number("artifactDays", "AI artifact age (days)", retention.aiArtifacts?.maxAgeDays ?? 14, 0, 3650)}
          {number("aiCheckpointDays", "AI checkpoint age (days)", retention.aiCheckpoints?.maxAgeDays ?? 7, 0, 3650)}
        </div>
        <p className="text-xs text-muted">The audit log is retained indefinitely.</p>
        <button className={adminPrimary + " justify-self-start"} disabled={busy}>Save retention</button>
      </Section>
    </div>}
    <p className="mt-6 text-xs text-muted">Model routing, provider credentials and probes are managed in <a className="text-accent underline" href="/admin/ai">AI administration</a>. <a className={adminButton + " ml-2 min-h-7 text-xs"} href="/admin/audit?action=config">Configuration history</a></p>
  </section>;
}
