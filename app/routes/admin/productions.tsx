import { validatedMutationOrigin } from "../../lib/request-origin.server";
import { ManagementDialog, SearchCombobox } from "../../components/admin/management-interactions";
import { Clapperboard, MoreHorizontal } from "lucide-react";
import { adminButton, adminInput, adminPage, adminPrimary, adminSurface, EmptyState, Notice, PageHeading, Status } from "../../components/admin/management-ui";
import { Form, Link, redirect, data, useBlocker, useNavigation, useSearchParams } from "react-router";
import { useEffect, useState } from "react";
import type { Route } from "./+types/productions";
import { requireProductionStaff, requireStaffCapability } from "../../lib/admin.server";
import { canStaff } from "../../lib/team-permissions";
import { createProduction } from "../../production/create";
import { validateProduction } from "../../production/validation";

type ProductionListRow = {
  id: string;
  title: string;
  description: string;
  version: number;
  updated_at: string;
  archived_at: string | null;
  published_revision_id: string | null;
  settings: unknown;
  scene_count: number;
  frames: number;
  total: number;
};

export async function loader({ request, context }: Route.LoaderArgs) {
  const { supabase, headers, roles, superAdmin } = await requireProductionStaff(request, context);
  const params = new URL(request.url).searchParams;
  const page = Math.max(1, Math.min(10000, Number.parseInt(params.get("page") ?? "", 10) || 1));
  const pageSize = 24;
  const mode = params.get("mode");
  const search = (params.get("q") ?? "").trim().slice(0, 160);
  const { data: rows, error } = await supabase.rpc("admin_production_list", {
    p_archived: params.has("archived"), p_mode: mode && ["timeline", "interactive", "hybrid"].includes(mode) ? mode : "",
    p_query: search, p_offset: (page - 1) * pageSize,
  }).abortSignal(request.signal);
  if (error) throw new Response("Unable to load production information.", { status: 500, headers });
  const pageRows = rows as ProductionListRow[];
  const count = Number(pageRows[0]?.total ?? 0);
  return data({ items: pageRows.map(({ scene_count, frames, total, ...item }) => ({
    ...item, stats: { count: Number(scene_count), frames: Number(frames) },
  })),
  page, more: page * pageSize < count, count, canCreate: canStaff(roles, "create"), superAdmin }, { headers });
}
export async function action({ request }: Route.ActionArgs) {
  const session = await requireProductionStaff(request);
  const { supabase, headers, superAdmin } = session;
  if (!validatedMutationOrigin(request))
    throw new Response("Invalid origin", { status: 403, headers });
  const f = await request.formData(),
    intent = f.get("intent"),
    id = String(f.get("id") ?? "");
  const libraryBody = intent === "create-library-body";
  if (intent === "archive" || intent === "restore" || libraryBody) {
    if (!superAdmin) throw new Response("Access denied.", { status: 403, headers });
  } else requireStaffCapability(session, "create");
  try {
    if (intent === "archive" || intent === "restore") {
      const { data: saved, error } = await supabase
        .from("productions")
        .update({
          archived_at: intent === "archive" ? new Date().toISOString() : null,
        })
        .eq("id", id).select("id").maybeSingle();
      if (error || !saved) throw new Error(error?.message ?? "The production is unavailable.");
      return redirect("/admin/productions" + new URL(request.url).search, { headers });
    }
    let p = createProduction(
      String(f.get("title") ?? "").trim() || "Untitled production",
      libraryBody ? { mode: "interactive", width: 720, height: 400 } : undefined,
    );
    if (intent === "duplicate") {
      const { data: archive, error } = await supabase.rpc("studio_load_working", {
        p_id: id,
      });
      if (error || !archive)
        throw new Error(error?.message ?? "Production not found");
      const result = validateProduction(archive.production);
      if (!result.success) throw new Error("Invalid source production");
      p = {
        ...structuredClone(result.production),
        id: p.id,
        title: result.production.title + " — Copy",
      };
    } else if (intent !== "create" && !libraryBody) throw new Error("Unknown operation");
    const { error } = libraryBody
      ? await supabase.rpc("studio_create_library_body", { p_document: p })
      : await supabase.rpc("studio_save", {
        p_document: p,
        p_expected: 0,
        p_label: null,
      });
    if (error) throw new Error(error.message);
    return redirect("/admin/studio?id=" + encodeURIComponent(p.id), {
      headers,
    });
  } catch (e) {
    return data(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 400, headers },
    );
  }
}
const dateFormat = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });

function formatMetadata(settings: unknown, stats: { count: number; frames: number } | undefined) {
  const { width, height, fps } = (settings ?? {}) as Record<string, number>;
  const parts: string[] = [];
  if (stats) parts.push(`${stats.count} ${stats.count === 1 ? "scene" : "scenes"}`);
  if (fps > 0) {
    if (stats) {
      const seconds = Math.floor(stats.frames / fps);
      parts.push(`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`);
    }
    parts.push(`${fps} fps`);
  }
  if (Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0) {
    let a = width, b = height;
    while (b) [a, b] = [b, a % b];
    parts.push(`${width} × ${height}`, `${width / a}:${height / a}`);
  }
  return parts.join(" · ");
}

export default function Productions({ loaderData, actionData }: Route.ComponentProps) {
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get("q") ?? "");
  const archived = params.has("archived");
  const mode = params.get("mode") ?? "";
  function filter(key: string, value: string) {
    const next = new URLSearchParams(params);
    next.delete("page");
    if (value) next.set(key, value); else next.delete(key);
    setParams(next, { replace: true, preventScrollReset: true });
  }
  useEffect(() => {
    if (search === (params.get("q") ?? "")) return;
    const timer = setTimeout(() => filter("q", search), 250);
    return () => clearTimeout(timer);
  }, [search, params]);
  function pageLink(page: number) {
    const next = new URLSearchParams(params);
    next.set("page", String(page));
    return "?" + next;
  }
  const [create, setCreate] = useState(false);
  const busy = useNavigation().state !== "idle";
  const [draftTitle, setDraftTitle] = useState("");
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    create && !!draftTitle.trim() && !busy && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (window.confirm("Discard the production title?")) blocker.proceed();
    else blocker.reset();
  }, [blocker]);
  useEffect(() => {
    if (!create || !draftTitle.trim()) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [create, draftTitle]);
  function close() {
    if (draftTitle.trim() && !window.confirm("Discard the production title?")) return;
    setCreate(false);
    setDraftTitle("");
  }
  const items = loaderData.items;
  return <main className={adminPage}>
    <PageHeading title="Productions" description="Manage the productions available in Unified Studio."
      actions={loaderData.canCreate && <button className={adminPrimary} type="button" aria-expanded={create} onClick={() => setCreate(true)}>New production</button>} />
    {create && <ManagementDialog title="New production" description="Name the production to start editing it in Studio." close={close}>
      <Form method="post" className="space-y-4 p-5">
        {actionData?.error && <Notice>{actionData.error}</Notice>}
        <label className="block text-sm">Production title<input name="title" required className={adminInput} autoFocus
          value={draftTitle} onChange={(event) => setDraftTitle(event.target.value)} /></label>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={adminButton} onClick={close}>Cancel</button>
          <button disabled={busy || !draftTitle.trim()} name="intent" value="create" className={adminPrimary}>{busy ? "Creating…" : "Create and open Studio"}</button>
        </div>
      </Form>
    </ManagementDialog>}
    {!create && actionData?.error && <Notice>{actionData.error}</Notice>}
    <div className="mb-4 flex flex-wrap items-end gap-3 rounded-xl border border-border bg-surface p-3">
      <input value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search productions"
        placeholder="Search productions" type="search" className={adminInput + " max-w-xs"} />
      <SearchCombobox label="Production mode" value={mode} empty="All modes" onSelect={value => filter("mode", value)}
        options={[["timeline", "Timeline"], ["interactive", "Interactive"], ["hybrid", "Interactive Timeline"]]} />
      <div className="flex gap-1" aria-label="Archive filter">
        {[false, true].map((value) => <button key={String(value)} className={adminButton + (archived === value ? " bg-soft" : "")}
          aria-pressed={archived === value} onClick={() => filter("archived", value ? "1" : "")}>{value ? "Archived" : "Active"}</button>)}
      </div>
      <p className="ml-auto text-sm text-muted" aria-live="polite">{loaderData.count} found</p>
    </div>
    {!items.length ? <EmptyState title={archived ? "No archived productions" : "No matching productions"}>
      {search || mode ? "Change the search or mode filter." : archived ? "Archived productions appear here." : "Create a production to get started."}
    </EmptyState> : <div className={adminSurface + " divide-y divide-border"}>
      {items.map((item) => <article key={item.id} className="flex flex-wrap items-center gap-x-5 gap-y-2 p-4">
        <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-lg bg-soft text-muted"><Clapperboard size={18} /></span>
        <div className="min-w-0 flex-1 basis-44">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="break-words font-semibold">{item.title}</h2>
            <Status>{archived ? "Archived" : `Revision ${item.version}`}</Status>
            {!archived && item.published_revision_id && <Status tone="positive">Published version</Status>}
          </div>
          {item.description && <p className="mt-1 line-clamp-2 text-sm text-muted">{item.description}</p>}
          <p className="mt-1 text-xs text-muted">{formatMetadata(item.settings, item.stats)}</p>
          <p className="mt-1 text-xs text-muted">Edited {dateFormat.format(new Date(item.updated_at))}</p>
        </div>
        {!archived && <Link className={adminPrimary} to={`/admin/studio?id=${encodeURIComponent(item.id)}`}>Open Studio</Link>}
        {!archived && <Link className={adminButton} to={`/admin/production-review/${item.id}`}>Review history</Link>}
        {(loaderData.superAdmin || loaderData.canCreate) && <details className="relative">
          <summary className="list-none cursor-pointer rounded-md p-2 text-muted hover:bg-soft" aria-label={"Actions for " + item.title}><MoreHorizontal size={18} /></summary>
          <Form method="post" className="absolute right-0 z-10 mt-1 grid min-w-36 gap-1 rounded-lg border border-border bg-surface p-1 shadow-lg" onSubmit={(event) => {
            if (((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement)?.value === "archive" &&
              !window.confirm("Delete this production from active use? Referenced productions are protected. Saved revisions are kept for restoration.")) event.preventDefault();
          }}>
            <input type="hidden" name="id" value={item.id} />
            {!archived && loaderData.canCreate && <button className={adminButton} disabled={busy} name="intent" value="duplicate">Duplicate</button>}
            {loaderData.superAdmin && <button className={adminButton} disabled={busy} name="intent" value={archived ? "restore" : "archive"}>
              {archived ? "Restore" : "Delete…"}
            </button>}
          </Form>
        </details>}
      </article>)}
    </div>}
    {(loaderData.page > 1 || loaderData.more) && <nav aria-label="Production pages" className="mt-4 flex items-center gap-3">
      {loaderData.page > 1 && <Link className={adminButton} to={pageLink(loaderData.page - 1)}>Previous</Link>}
      <span className="text-sm text-muted">Page {loaderData.page}</span>
      {loaderData.more && <Link className={adminButton} to={pageLink(loaderData.page + 1)}>Next</Link>}
    </nav>}
  </main>;
}
