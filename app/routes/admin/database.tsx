import { Form, data, useNavigation, useSearchParams } from "react-router";
import { z } from "zod";
import type { Route } from "./+types/database";
import { requireAdmin } from "../../lib/admin.server";
import { adminError, MIGRATION_NOTICE, schemaMissing } from "../../lib/admin-ops.server";
import { validatedMutationOrigin } from "../../lib/request-origin.server";
import { formatBytes, formatDate, formatNumber } from "../../lib/format";
import { adminButton, adminInput, adminPage, adminPrimary, adminSurface, Notice, PageHeading, Status } from "../../components/admin/management-ui";

const CATEGORIES = {
  "duplicate-production-revisions": "Production revisions whose content is identical to an earlier revision (published, reviewed and referenced revisions are kept).",
  "expired-production-checkpoints": "Automatic and AI checkpoints beyond the retention policy. Named, published and referenced revisions are kept.",
  "duplicate-resource-revisions": "Resource revisions identical to an earlier revision and not referenced by any production.",
  "stale-autosaves": "Autosaves older than the retention period or superseded by a later save.",
  "expired-ai-artifacts": "Intermediate AI job artifacts (drafts, frames, evaluations) for finished jobs past retention.",
  "expired-ai-checkpoints": "AI graph checkpoints for finished jobs past retention.",
  "unreferenced-media": "Stored media not referenced by any resource revision or post. Review only.",
  "unused-resources": "Resources no production or catalogue entry references. Review only.",
} as const;
type Category = keyof typeof CATEGORIES;
type Preview = { category: Category; items: { type: string; id: string; parent: string | null; reason: string; bytes: number }[];
  count: number; bytes: number; token: string; executable: boolean; previewedAt: string };

export async function loader({ request, context }: Route.LoaderArgs) {
  const { supabase, headers } = await requireAdmin(request, context);
  headers.set("Cache-Control", "private, no-store");
  const url = new URL(request.url);
  const preview = z.enum(Object.keys(CATEGORIES) as [Category, ...Category[]]).safeParse(url.searchParams.get("preview"));
  const [overview, tables, indexes, revisions, storage, queries, runs, cleanup] = await Promise.all([
    supabase.rpc("admin_db_overview"), supabase.rpc("admin_db_table_stats"), supabase.rpc("admin_db_index_stats"),
    supabase.rpc("admin_db_revision_stats", { p_limit: 15 }), supabase.rpc("admin_db_storage_stats"), supabase.rpc("admin_db_query_stats", { p_limit: 15 }),
    supabase.from("wisnip_cleanup_runs").select("id,category,actor_id,item_count,bytes,created_at").order("created_at", { ascending: false }).limit(10),
    preview.success ? supabase.rpc("admin_cleanup_preview", { p_category: preview.data, p_limit: 500 }) : Promise.resolve({ data: null, error: null }),
  ]);
  if (overview.error) return data({ error: schemaMissing(overview.error) ? MIGRATION_NOTICE : adminError(overview.error, "Unable to read database diagnostics."),
    overview: null, tables: [], indexes: [], revisions: [], storage: [], queries: [], runs: [], preview: null }, { headers });
  return data({ error: null, overview: overview.data as Record<string, number | string | boolean>,
    tables: (tables.data ?? []) as Record<string, string | number | null>[], indexes: (indexes.data ?? []) as Record<string, string | number | boolean | null>[],
    revisions: (revisions.data ?? []) as Record<string, string | number | null>[], storage: (storage.data ?? []) as Record<string, string | number | null>[],
    queries: (queries.data ?? []) as Record<string, string | number>[], runs: (runs.data ?? []) as Record<string, string | number>[],
    preview: (cleanup.data ?? null) as Preview | null }, { headers });
}

export async function action({ request, context }: Route.ActionArgs) {
  const { supabase, headers } = await requireAdmin(request, context);
  if (!validatedMutationOrigin(request)) throw new Response("Invalid origin", { status: 403, headers });
  const input = z.object({ category: z.enum(Object.keys(CATEGORIES) as [Category, ...Category[]]), token: z.string().regex(/^[0-9a-f]{32}$/),
    confirmation: z.string().max(80) }).safeParse(Object.fromEntries(await request.formData()));
  if (!input.success) return data({ error: "Preview the cleanup first.", result: null }, { status: 400, headers });
  const { data: result, error } = await supabase.rpc("admin_cleanup_execute", { p_category: input.data.category, p_token: input.data.token,
    p_confirmation: input.data.confirmation.trim(), p_limit: 500 });
  if (error) return data({ error: adminError(error, "Cleanup did not run."), result: null }, { status: 409, headers });
  return data({ error: null, result: result as { deleted: number; bytes?: number } }, { headers });
}

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return <div className={adminSurface + " p-3"}><p className="text-xs text-muted">{label}</p><p className="text-lg font-semibold tabular-nums">{value}</p>
    {hint && <p className="text-xs text-muted">{hint}</p>}</div>;
}

function Table({ caption, columns, rows }: { caption: string; columns: [string, string, ((v: unknown) => string)?][]; rows: Record<string, unknown>[] }) {
  return <div className={adminSurface + " overflow-x-auto"}>
    <table className="w-full text-sm"><caption className="p-3 text-left font-semibold">{caption}</caption>
      <thead><tr className="border-y border-border text-xs text-muted">{columns.map(([, label]) => <th key={label} className="px-3 py-2 text-left font-medium">{label}</th>)}</tr></thead>
      <tbody>{rows.map((row, i) => <tr key={i} className="border-b border-border/60 last:border-0">{columns.map(([key, , format]) =>
        <td key={key} className="max-w-xs truncate px-3 py-1.5 tabular-nums" title={String(row[key] ?? "")}>{format ? format(row[key]) : String(row[key] ?? "—")}</td>)}</tr>)}
        {!rows.length && <tr><td className="px-3 py-3 text-muted" colSpan={columns.length}>No data.</td></tr>}</tbody>
    </table></div>;
}

export default function Database({ loaderData, actionData }: Route.ComponentProps) {
  const { error, overview, tables, indexes, revisions, storage, queries, runs, preview } = loaderData;
  const [params] = useSearchParams();
  const busy = useNavigation().state !== "idle";
  const bytes = (v: unknown) => formatBytes(v as number);
  const n = (v: unknown) => formatNumber(v as number);
  const unusedIndexes = indexes.filter((index) => Number(index.scans) === 0 && !index.is_primary && !index.is_unique);
  return <section className={adminPage}>
    <PageHeading title="Database and storage" description="Measured from live statistics. Cleanup is previewed first, re-verified in one transaction, protected against referenced data and recorded. There is no SQL console." />
    {error && <Notice>{error}</Notice>}
    {overview && <>
      <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
        <Metric label="Database size" value={bytes(overview.databaseBytes)} />
        <Metric label="Production revisions" value={n(overview.productionRevisions)} hint={`${bytes(overview.productionRevisionBytes)} · ${n(overview.duplicateProductionRevisions)} duplicate`} />
        <Metric label="Resource revisions" value={n(overview.resourceRevisions)} hint={`${bytes(overview.resourceRevisionBytes)} · ${n(overview.duplicateResourceRevisions)} duplicate`} />
        <Metric label="Catalogue publications" value={n(overview.cataloguePublications)} hint={`${n(overview.duplicateCataloguePublications)} identical republications`} />
        <Metric label="Storage" value={bytes(overview.storageBytes)} hint={`${n(overview.storageObjects)} objects`} />
        <Metric label="AI state" value={bytes(Number(overview.aiArtifactBytes) + Number(overview.aiCheckpointBytes))} hint={`${n(overview.aiJobs)} jobs · ${n(overview.autosaves)} autosaves`} />
      </div>

      <div className={adminSurface + " mb-5 p-4"}>
        <h2 className="font-semibold">Cleanup</h2>
        <p className="mb-3 text-sm text-muted">Choose a category to preview exactly what would be removed. Nothing is deleted until you confirm the previewed set.</p>
        <Form method="get" className="flex flex-wrap gap-2">
          <select className={adminInput + " max-w-md"} name="preview" defaultValue={params.get("preview") ?? ""} aria-label="Cleanup category">
            <option value="" disabled>Choose a category</option>
            {Object.keys(CATEGORIES).map((key) => <option key={key} value={key}>{key}</option>)}
          </select>
          <button className={adminButton} disabled={busy}>Preview (dry run)</button>
        </Form>
        {preview && <div className="mt-4 space-y-3">
          <p className="text-sm">{CATEGORIES[preview.category]}</p>
          <p className="flex flex-wrap items-center gap-2 text-sm"><Status tone={preview.count ? "warning" : "positive"}>{preview.count} item(s)</Status>
            <span>{formatBytes(preview.bytes)} reclaimable</span><span className="text-xs text-muted">previewed {formatDate(preview.previewedAt)}</span></p>
          {preview.count > 0 && <details><summary className="cursor-pointer text-sm">Items</summary>
            <ul className="mt-2 max-h-64 space-y-1 overflow-auto text-xs">{preview.items.map((item) => <li key={item.type + item.id}>
              <code>{item.type}</code> {item.id}{item.parent ? ` (in ${item.parent})` : ""} — {item.reason} · {formatBytes(item.bytes)}</li>)}</ul></details>}
          {preview.count > 0 && (preview.executable
            ? <Form method="post" className="grid max-w-md gap-2 rounded-md border border-red-500/40 p-3">
              <input type="hidden" name="category" value={preview.category} /><input type="hidden" name="token" value={preview.token} />
              <label className="grid gap-1 text-sm">Type <code>{preview.category}</code> to delete these {preview.count} item(s)
                <input className={adminInput} name="confirmation" autoComplete="off" required /></label>
              <button className={adminPrimary} disabled={busy}>Delete previewed items</button>
              <p className="text-xs text-muted">If anything changed since the preview, the cleanup is refused and nothing is deleted.</p>
            </Form>
            : <p className="text-sm text-muted">This category is for review only. Remove items individually where they are managed.</p>)}
        </div>}
        {actionData?.error && <div className="mt-3"><Notice>{actionData.error}</Notice></div>}
        {actionData?.result && <p role="status" className="mt-3 text-sm text-accent">Deleted {actionData.result.deleted} item(s).</p>}
        {runs.length > 0 && <details className="mt-4"><summary className="cursor-pointer text-sm">Cleanup history</summary>
          <ul className="mt-2 space-y-1 text-xs">{runs.map((run) => <li key={run.id}>{formatDate(String(run.created_at))} · <code>{run.category}</code> · {run.item_count} item(s) · {formatBytes(run.bytes)}</li>)}</ul></details>}
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <Table caption="Largest tables" rows={tables.slice(0, 15)} columns={[["table_name", "Table"], ["total_bytes", "Total", bytes], ["index_bytes", "Indexes", bytes],
          ["live_rows", "Rows", n], ["dead_rows", "Dead", n], ["seq_scans", "Seq scans", n], ["index_scans", "Index scans", n]]} />
        <Table caption="Revision growth by entity" rows={revisions} columns={[["entity_type", "Type"], ["title", "Title"], ["revisions", "Revisions", n],
          ["distinct_contents", "Distinct", n], ["bytes", "Size", bytes], ["duplicate_bytes", "Duplicate", bytes]]} />
        <Table caption="Storage buckets" rows={storage} columns={[["bucket", "Bucket"], ["objects", "Objects", n], ["bytes", "Size", bytes], ["newest", "Newest", (v) => formatDate(v as string)]]} />
        <Table caption={`Unused indexes (${unusedIndexes.length}) — candidates only; verify over a representative period before dropping`} rows={unusedIndexes.slice(0, 15)}
          columns={[["table_name", "Table"], ["index_name", "Index"], ["index_bytes", "Size", bytes]]} />
        <div className="xl:col-span-2">{overview.statementsAvailable
          ? <Table caption="Slowest statements (pg_stat_statements)" rows={queries} columns={[["query", "Query"], ["calls", "Calls", n],
            ["mean_ms", "Mean ms", (v) => Number(v).toFixed(1)], ["total_ms", "Total ms", (v) => Math.round(Number(v)).toLocaleString()]]} />
          : <p className="text-sm text-muted">Enable the pg_stat_statements extension to measure statement performance here.</p>}</div>
      </div>
    </>}
  </section>;
}
