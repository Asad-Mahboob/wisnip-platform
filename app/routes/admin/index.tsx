import { adminPage, adminSurface, PageHeading, Status } from "../../components/admin/management-ui";
import { data, Link, redirect } from "react-router";
import type { Route } from "./+types/index";
import { requireAdmin, requireProductionStaff } from "../../lib/admin.server";
import { draftError } from "../../catalogue/store.server";
import { managementDate } from "../../components/admin/catalogue-listing";
import { sectionFor, type Kind } from "../../catalogue/model";

type DashboardEntry = {
  id: string; kind: Kind; parent_id: string | null; published_id: string | null; updated_at: string;
  title: string; release_at: string | null; starts_at: string | null; active: string | null;
};

async function dashboardEntries(db: Awaited<ReturnType<typeof requireAdmin>>["supabase"]) {
  const entries: DashboardEntry[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await db.from("catalogue_entries")
      .select("id,kind,parent_id,published_id,updated_at,title:draft->>title,release_at:draft->>releaseAt,starts_at:draft->>startsAt,active:draft->>active")
      .is("archived_at", null).order("id").range(offset, offset + 499);
    if (error) throw error;
    entries.push(...data as DashboardEntry[]);
    if (data.length < 500) return entries;
  }
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const { supabase, headers, superAdmin } = await requireProductionStaff(request, context);
  if (!superAdmin) return redirect("/admin/productions", { headers });
  const [catalogue, productions, resources, activity, recentProductions, recentResources] = await Promise.allSettled([
    dashboardEntries(supabase),
    supabase.from("productions").select("id", { count: "exact", head: true }).is("archived_at", null),
    supabase.from("resources").select("id", { count: "exact", head: true }).is("archived_at", null),
    supabase.from("catalogue_publications").select("entry_id,created_at").order("created_at", { ascending: false }).limit(8),
    supabase.from("productions").select("id,title,updated_at").is("archived_at", null).order("updated_at", { ascending: false }).limit(5),
    supabase.from("resource_revisions").select("resource_id,created_at,name:document->>name").order("created_at", { ascending: false }).limit(15),
  ]);
  const entries = catalogue.status === "fulfilled" ? catalogue.value : [];
  const catalogueError = catalogue.status === "rejected" ? draftError(catalogue.reason) : null;
  const count = (result: typeof productions) =>
    result.status === "fulfilled" && !result.value.error ? result.value.count ?? 0 : null;
  const rows = <T,>(result: PromiseSettledResult<{ data: T[] | null; error: unknown }>) =>
    result.status === "fulfilled" && !result.value.error ? result.value.data ?? [] : null;
  return data({ entries, catalogueError, productions: count(productions), resources: count(resources),
    publishing: rows(activity), recentProductions: rows(recentProductions), recentResources: rows(recentResources) }, { headers });
}

export default function AdminDashboard({ loaderData }: Route.ComponentProps) {
  const { entries, catalogueError, productions, resources } = loaderData;
  const count = (kind: Kind) => catalogueError ? null : entries.filter((row) => row.kind === kind).length;
  const cards = [
    ["Subjects", "/admin/subjects", count("subject")],
    ["Topics", "/admin/topics", count("topic")],
    ["Flow", "/admin/flow", count("flow")],
    ["Journeys", "/admin/journeys", count("journey")],
    ["Productions", "/admin/productions", productions],
    ["Resources", "/admin/resources", resources],
  ] as const;
  const content = entries.filter((row) => ["flow", "journey", "journey-item", "library"].includes(row.kind));
  const latest = [...entries].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 8);
  const upcoming = entries.flatMap((entry) => {
    const start = entry.kind === "journey" ? entry.release_at : entry.active === "true" ? entry.starts_at : null;
    return start && Date.parse(start) > Date.now() ? [{ entry, start }] : [];
  }).sort((a, b) => a.start.localeCompare(b.start)).slice(0, 6);
  const entryLink = (entry: DashboardEntry) => "/admin/" + sectionFor(entry.kind) +
    (entry.kind === "journey-item" ? "?id=" + entry.parent_id + "&item=" + entry.id : "?id=" + entry.id);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const publications = loaderData.publishing?.flatMap((event) => {
    const entry = byId.get(event.entry_id);
    return entry ? [{ key: event.entry_id + event.created_at, name: entry.title, date: event.created_at, to: entryLink(entry) }] : [];
  });
  const resourceRows = loaderData.recentResources && [...new Map([...loaderData.recentResources].reverse()
    .map((row) => [row.resource_id, row])).values()].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 5);
  return <div className={adminPage}>
    <PageHeading title="Dashboard" description="Review your catalogue and jump back into your work." />
    {catalogueError && <p role="alert" className="mb-4 rounded border border-border p-3">{catalogueError}</p>}
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      {cards.map(([label, to, total]) => <Link key={to} to={to} className={adminSurface + " block p-4 hover:bg-soft focus-visible:outline-2 focus-visible:outline-accent"}>
        <div className="text-sm text-muted">{label}</div>
        <div className="mt-1 text-2xl font-semibold">{total ?? "—"}</div>
      </Link>)}
    </div>
    <div className="my-5 flex flex-wrap gap-2">
      {[["New subject", "/admin/subjects?id=new"], ["New topic", "/admin/topics?id=new"], ["New Flow", "/admin/flow?id=new"],
        ["New Journey", "/admin/journeys?id=new"], ["New library entry", "/admin/library?id=new"], ["Manage productions", "/admin/productions"]]
        .map(([label, to]) => <Link key={to} className="rounded border border-border bg-surface px-3 py-2 text-sm hover:bg-soft" to={to}>{label}</Link>)}
    </div>
    <div className="grid gap-4 lg:grid-cols-2">
      <Activity title="Upcoming releases and editions" rows={catalogueError ? null : upcoming.map(({ entry, start }) =>
        ({ key: entry.id, name: entry.title, date: start, to: entryLink(entry) }))} empty="No upcoming releases or editions." />
      <Activity title="Recent publishing" rows={publications ?? null} empty="Published snapshots appear here." />
      <Activity title="Recent productions" rows={loaderData.recentProductions?.map((row) =>
        ({ key: row.id, name: row.title, date: row.updated_at, to: "/admin/studio?id=" + row.id })) ?? null} empty="No productions yet." />
      <Activity title="Recent resource revisions" rows={resourceRows?.map((row) =>
        ({ key: row.resource_id, name: row.name ?? "Resource", date: row.created_at, to: "/admin/resources?resource=" + row.resource_id })) ?? null} empty="No resource revisions yet." />
    {!catalogueError && <section className="lg:col-span-2 space-y-3 rounded-lg border border-border bg-surface p-4">
      <p className="text-sm text-muted">{content.filter((row) => !row.published_id).length} drafts · {content.filter((row) => row.published_id).length} published</p>
      <h2 className="font-semibold">Recently edited</h2>
      {latest.length ? <ul className="space-y-2">
        {latest.map((entry) => {
          const query = entry.kind === "journey-item" ? `id=${entry.parent_id}&item=${entry.id}` : `id=${entry.id}`;
          return <li key={entry.id} className="flex flex-wrap justify-between gap-2 border-t border-border pt-2 text-sm">
            <Link className="text-accent" to={`/admin/${sectionFor(entry.kind)}?${query}`}>{entry.title}</Link>
            <time dateTime={entry.updated_at} className="text-muted">{new Date(entry.updated_at).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })}</time>
          </li>;
        })}
      </ul> : <p className="text-sm text-muted">Catalogue updates appear here once entries are saved.</p>}
    </section>}
    </div>
  </div>;
}

function Activity({ title, rows, empty }: {
  title: string; rows: { key: string; name: string; date: string; to: string }[] | null; empty: string;
}) {
  return <section className={adminSurface + " p-4"}><h2 className="font-semibold">{title}</h2>
    {rows?.length ? <ul className="mt-3 divide-y divide-border">{rows.map((row) =>
      <li key={row.key} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
        <Link className="font-medium hover:underline" to={row.to}>{row.name}</Link>
        <time className="text-muted" dateTime={row.date}>{managementDate.format(new Date(row.date))}</time>
      </li>)}</ul> : <p className="mt-2 text-sm text-muted">{rows ? empty : "Activity is currently unavailable."}</p>}
  </section>;
}
