import { Form, data, useSearchParams } from "react-router";
import type { Route } from "./+types/analytics";
import { requireAdmin } from "../../lib/admin.server";
import { MIGRATION_NOTICE, schemaMissing } from "../../lib/admin-ops.server";
import { formatNumber } from "../../lib/format";
import { adminButton, adminInput, adminPage, adminSurface, Notice, PageHeading } from "../../components/admin/management-ui";

type Analytics = {
  days: number; members: number; newMembers: number; activeMembers: number; posts: number; hiddenPosts: number; reactions: number;
  flowViews: number; flowCompletions: number; journeyViews: number;
  catalogue: Record<string, { published: number; draft: number; archived: number }>;
  topFlows: { id: string; title: string | null; views: number; completions: number }[];
  daily: { day: string; views: number; posts: number; members: number }[];
};
type Usage = { model: string; calls: number; errors: number; rate_limited: number; prompt_tokens: number; completion_tokens: number; avg_latency_ms: number };

export async function loader({ request, context }: Route.LoaderArgs) {
  const { supabase, headers } = await requireAdmin(request, context);
  headers.set("Cache-Control", "private, no-store");
  const days = [7, 30, 90].includes(Number(new URL(request.url).searchParams.get("days"))) ? Number(new URL(request.url).searchParams.get("days")) : 30;
  const [analytics, usage] = await Promise.all([supabase.rpc("admin_platform_analytics", { p_days: days }), supabase.rpc("ai_usage_summary", { p_days: days })]);
  if (analytics.error) return data({ error: schemaMissing(analytics.error) ? MIGRATION_NOTICE : "Unable to load analytics.", analytics: null, usage: [] as Usage[] }, { headers });
  return data({ error: null, analytics: analytics.data as Analytics, usage: (usage.data ?? []) as Usage[] }, { headers });
}

function Tile({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return <div className={adminSurface + " p-4"}><p className="text-xs text-muted">{label}</p>
    <p className="text-2xl font-semibold tabular-nums">{formatNumber(value)}</p>{hint && <p className="text-xs text-muted">{hint}</p>}</div>;
}

/** Single-series daily bars: one accent hue, no legend, per-bar hover tooltip, table view below. */
function DailyViews({ daily }: { daily: Analytics["daily"] }) {
  const max = Math.max(1, ...daily.map((d) => d.views));
  return <figure className={adminSurface + " p-4"}>
    <figcaption className="mb-3 flex items-baseline justify-between"><span className="font-semibold">Flow views per day</span>
      <span className="text-xs text-muted">peak {formatNumber(max)}</span></figcaption>
    <div className="flex h-40 items-end gap-[2px] border-b border-border" role="img" aria-label="Daily Flow views; see table for values">
      {daily.map((d) => <div key={d.day} className="group relative flex h-full min-w-0 flex-1 items-end">
        <div className="w-full rounded-t-[4px] bg-accent/80 group-hover:bg-accent" style={{ height: d.views ? `max(2px, ${(100 * d.views) / max}%)` : 0 }} />
        <div role="tooltip" className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 whitespace-nowrap rounded border border-border bg-surface px-2 py-1 text-xs shadow group-hover:block">
          {d.day}: {formatNumber(d.views)} views · {formatNumber(d.posts)} posts · {formatNumber(d.members)} new members</div>
      </div>)}
    </div>
    <div className="mt-1 flex justify-between text-[10px] text-muted"><span>{daily[0]?.day}</span><span>{daily.at(-1)?.day}</span></div>
    <details className="mt-3"><summary className="cursor-pointer text-xs text-muted">Table view</summary>
      <table className="mt-2 w-full text-xs"><thead><tr className="text-left text-muted"><th>Day</th><th>Views</th><th>Posts</th><th>New members</th></tr></thead>
        <tbody>{daily.map((d) => <tr key={d.day} className="tabular-nums"><td>{d.day}</td><td>{d.views}</td><td>{d.posts}</td><td>{d.members}</td></tr>)}</tbody></table></details>
  </figure>;
}

export default function Analytics({ loaderData }: Route.ComponentProps) {
  const { error, analytics: a, usage } = loaderData;
  const [params] = useSearchParams();
  return <section className={adminPage}>
    <PageHeading title="Analytics" description="Aggregate platform activity. No individual member data is shown."
      actions={<Form method="get" className="flex gap-2"><select name="days" className={adminInput} defaultValue={params.get("days") ?? "30"} aria-label="Period">
        <option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option></select><button className={adminButton}>Apply</button></Form>} />
    {error && <Notice>{error}</Notice>}
    {a && <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Tile label="Members" value={a.members} hint={`${formatNumber(a.newMembers)} new`} />
        <Tile label="Active members" value={a.activeMembers} />
        <Tile label="Flow views" value={a.flowViews} hint={`${formatNumber(a.flowCompletions)} completed`} />
        <Tile label="Journey views" value={a.journeyViews} />
        <Tile label="Cluster posts" value={a.posts} hint={`${formatNumber(a.hiddenPosts)} hidden overall`} />
        <Tile label="Reactions (all time)" value={a.reactions} />
      </div>
      <DailyViews daily={a.daily} />
      <div className="grid gap-5 lg:grid-cols-2">
        <div className={adminSurface + " overflow-x-auto p-4"}><h2 className="mb-2 font-semibold">Most viewed Flows</h2>
          <table className="w-full text-sm"><thead><tr className="text-left text-xs text-muted"><th className="py-1">Flow</th><th>Views</th><th>Completed</th></tr></thead>
            <tbody>{a.topFlows.map((f) => <tr key={f.id} className="border-t border-border/60 tabular-nums"><td className="py-1.5">{f.title ?? f.id}</td><td>{formatNumber(f.views)}</td><td>{formatNumber(f.completions)}</td></tr>)}
              {!a.topFlows.length && <tr><td colSpan={3} className="py-2 text-muted">No views in this period.</td></tr>}</tbody></table></div>
        <div className={adminSurface + " overflow-x-auto p-4"}><h2 className="mb-2 font-semibold">Catalogue</h2>
          <table className="w-full text-sm"><thead><tr className="text-left text-xs text-muted"><th className="py-1">Kind</th><th>Published</th><th>Draft</th><th>Archived</th></tr></thead>
            <tbody>{Object.entries(a.catalogue).map(([kind, c]) => <tr key={kind} className="border-t border-border/60 tabular-nums"><td className="py-1.5">{kind}</td><td>{c.published}</td><td>{c.draft}</td><td>{c.archived}</td></tr>)}</tbody></table></div>
      </div>
      <div className={adminSurface + " overflow-x-auto p-4"}><h2 className="mb-2 font-semibold">AI usage</h2>
        <table className="w-full text-sm"><thead><tr className="text-left text-xs text-muted"><th className="py-1">Model</th><th>Calls</th><th>Errors</th><th>Rate limited</th><th>Tokens in / out</th><th>Avg latency</th></tr></thead>
          <tbody>{usage.map((u) => <tr key={u.model} className="border-t border-border/60 tabular-nums"><td className="py-1.5">{u.model}</td><td>{formatNumber(u.calls)}</td><td>{formatNumber(u.errors)}</td>
            <td>{formatNumber(u.rate_limited)}</td><td>{formatNumber(u.prompt_tokens)} / {formatNumber(u.completion_tokens)}</td><td>{u.avg_latency_ms} ms</td></tr>)}
            {!usage.length && <tr><td colSpan={6} className="py-2 text-muted">No AI calls in this period.</td></tr>}</tbody></table></div>
    </div>}
  </section>;
}
