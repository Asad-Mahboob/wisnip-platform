import { Form, data, useSearchParams } from "react-router";
import type { Route } from "./+types/audit";
import { requireAdmin } from "../../lib/admin.server";
import { MIGRATION_NOTICE, schemaMissing } from "../../lib/admin-ops.server";
import { formatDate } from "../../lib/format";
import { adminButton, adminInput, adminPage, adminSurface, EmptyState, Notice, PageHeading, Status } from "../../components/admin/management-ui";

type AuditRow = { id: number; actor_id: string | null; action: string; target_type: string; target_id: string | null; summary: string;
  changes: Record<string, unknown>; source: "admin" | "ai" | "system"; ai_job_id: string | null; created_at: string };

const PAGE = 50;

export async function loader({ request, context }: Route.LoaderArgs) {
  const { supabase, headers } = await requireAdmin(request, context);
  headers.set("Cache-Control", "private, no-store");
  const url = new URL(request.url);
  const action = (url.searchParams.get("action") ?? "").trim().slice(0, 80);
  const source = url.searchParams.get("source") ?? "";
  const target = (url.searchParams.get("target") ?? "").trim().slice(0, 200);
  const before = Number(url.searchParams.get("before")) || null;
  let query = supabase.from("wisnip_audit_log").select("id,actor_id,action,target_type,target_id,summary,changes,source,ai_job_id,created_at")
    .order("id", { ascending: false }).limit(PAGE + 1);
  if (action) query = query.like("action", action.replace(/[%_]/g, "") + "%");
  if (["admin", "ai", "system"].includes(source)) query = query.eq("source", source);
  if (target) query = query.eq("target_id", target);
  if (before) query = query.lt("id", before);
  const { data: rows, error } = await query;
  if (error) return data({ rows: [] as AuditRow[], more: false, emails: {} as Record<string, string>, error: schemaMissing(error) ? MIGRATION_NOTICE : "Unable to load the audit log." }, { headers });
  const list = (rows ?? []) as AuditRow[];
  const actors = [...new Set(list.map((row) => row.actor_id).filter((id): id is string => !!id))];
  const emails: Record<string, string> = {};
  if (actors.length) {
    const { data: users } = await supabase.rpc("admin_list_users", { p_query: "", p_offset: 0 });
    for (const user of (users ?? []) as { id: string; email: string }[]) if (actors.includes(user.id)) emails[user.id] = user.email;
  }
  return data({ rows: list.slice(0, PAGE), more: list.length > PAGE, emails, error: null }, { headers });
}

export default function Audit({ loaderData }: Route.ComponentProps) {
  const [params] = useSearchParams();
  const { rows, more, emails, error } = loaderData;
  const next = new URLSearchParams(params);
  if (rows.length) next.set("before", String(rows.at(-1)!.id));
  return <section className={adminPage}>
    <PageHeading title="Audit log" description="Append-only record of administrative and AI actions: actor, action, target, time and changes." />
    <Form method="get" className="mb-4 flex flex-wrap items-end gap-2" role="search">
      <label className="grid gap-1 text-xs">Action prefix<input className={adminInput} name="action" defaultValue={params.get("action") ?? ""} placeholder="e.g. ai.tool or moderation" /></label>
      <label className="grid gap-1 text-xs">Source<select className={adminInput} name="source" defaultValue={params.get("source") ?? ""}>
        <option value="">Any</option><option value="admin">Administrator</option><option value="ai">AI</option><option value="system">System</option></select></label>
      <label className="grid gap-1 text-xs">Target ID<input className={adminInput} name="target" defaultValue={params.get("target") ?? ""} /></label>
      <button className={adminButton}>Filter</button>
    </Form>
    {error && <Notice>{error}</Notice>}
    {!error && !rows.length && <EmptyState title="No matching audit entries" />}
    <ol className={rows.length ? adminSurface + " divide-y divide-border" : ""}>
      {rows.map((row) => <li key={row.id} className="grid gap-1 p-3 text-sm md:grid-cols-[11rem_minmax(0,1fr)]">
        <div className="text-xs text-muted"><time dateTime={row.created_at}>{formatDate(row.created_at)}</time>
          <div className="truncate" title={row.actor_id ?? ""}>{row.actor_id ? emails[row.actor_id] ?? row.actor_id.slice(0, 8) : "system"}</div></div>
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2"><code className="text-xs">{row.action}</code>
            {row.source !== "admin" && <Status tone={row.source === "ai" ? "warning" : "neutral"}>{row.source === "ai" ? "AI" : row.source}</Status>}
            <span className="text-xs text-muted">{row.target_type}{row.target_id ? ` · ${row.target_id}` : ""}</span></p>
          {row.summary && <p className="mt-0.5">{row.summary}</p>}
          {Object.keys(row.changes ?? {}).length > 0 && <details className="mt-1"><summary className="cursor-pointer text-xs text-muted">Changes</summary>
            <pre className="mt-1 max-h-64 overflow-auto rounded bg-soft p-2 text-xs">{JSON.stringify(row.changes, null, 2)}</pre></details>}
          {row.ai_job_id && <p className="text-xs text-muted">AI job {row.ai_job_id}</p>}
        </div>
      </li>)}
    </ol>
    {more && <a className={adminButton + " mt-4"} href={"?" + next.toString()}>Older entries</a>}
  </section>;
}
