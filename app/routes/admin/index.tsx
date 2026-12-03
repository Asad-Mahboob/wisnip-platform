import { adminPage, adminSurface, PageHeading, Status } from "../../components/admin/management-ui";
import { data, Link } from "react-router";
import type { Route } from "./+types/index";
import { requireAdmin } from "../../lib/admin.server";
import { readCatalogue, draftError } from "../../catalogue/store.server";
import { sectionFor, type Entry } from "../../catalogue/model";

export async function loader({ request }: Route.LoaderArgs) {
  const { supabase, headers } = await requireAdmin(request);
  const [catalogue, productions, resources] = await Promise.allSettled([
    readCatalogue(supabase),
    supabase.from("productions").select("id", { count: "exact", head: true }).is("archived_at", null),
    supabase.from("resources").select("id", { count: "exact", head: true }).is("archived_at", null),
  ]);
  const entries = catalogue.status === "fulfilled" ? catalogue.value.filter((entry) => !entry.archived_at) : [];
  const catalogueError = catalogue.status === "rejected" ? draftError(catalogue.reason) : null;
  const count = (result: typeof productions) =>
    result.status === "fulfilled" && !result.value.error ? result.value.count ?? 0 : null;
  return data({ entries, catalogueError, productions: count(productions), resources: count(resources) }, { headers });
}

export default function AdminDashboard({ loaderData }: Route.ComponentProps) {
  const { entries, catalogueError, productions, resources } = loaderData;
  const count = (kind: Entry["kind"]) => catalogueError ? null : entries.filter((row) => row.kind === kind).length;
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
  return <main className={adminPage}>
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
    {!catalogueError && <section className="max-w-3xl space-y-3 rounded-lg border border-border bg-surface p-4">
      <p className="text-sm text-muted">{content.filter((row) => !row.published_id).length} drafts · {content.filter((row) => row.published_id).length} published</p>
      <h2 className="font-semibold">Recently edited</h2>
      {latest.length ? <ul className="space-y-2">
        {latest.map((entry) => {
          const query = entry.kind === "journey-item" ? `id=${entry.parent_id}&item=${entry.id}` : `id=${entry.id}`;
          return <li key={entry.id} className="flex flex-wrap justify-between gap-2 border-t border-border pt-2 text-sm">
            <Link className="text-accent" to={`/admin/${sectionFor(entry.kind)}?${query}`}>{entry.draft.title}</Link>
            <time dateTime={entry.updated_at} className="text-muted">{new Date(entry.updated_at).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })}</time>
          </li>;
        })}
      </ul> : <p className="text-sm text-muted">Catalogue updates appear here once entries are saved.</p>}
    </section>}
  </main>;
}
