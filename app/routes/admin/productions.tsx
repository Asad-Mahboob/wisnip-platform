import { ManagementDialog, SearchCombobox } from "../../components/admin/management-interactions";
import { Clapperboard, MoreHorizontal } from "lucide-react";
import { adminButton, adminInput, adminPage, adminPrimary, adminSurface, EmptyState, Notice, PageHeading, Status } from "../../components/admin/management-ui";
import { Form, Link, redirect, data, useBlocker, useNavigation } from "react-router";
import { useEffect, useState } from "react";
import type { Route } from "./+types/productions";
import { requireAdmin } from "../../lib/admin.server";
import { createProduction } from "../../production/create";
import { validateProduction } from "../../production/validation";
export async function loader({ request }: Route.LoaderArgs) {
  const { supabase, headers } = await requireAdmin(request);
  const [items, scenes] = await Promise.all([
    supabase.from("productions").select("id,title,description,version,updated_at,archived_at,settings:document->settings")
      .order("updated_at", { ascending: false }),
    supabase.from("production_scenes").select("production_id,frames:document->durationInFrames"),
  ]);
  if (items.error || scenes.error) throw new Response("Unable to load production information.", { status: 500, headers });
  const stats = new Map<string, { count: number; frames: number }>();
  for (const scene of scenes.data ?? []) {
    const current = stats.get(scene.production_id) ?? { count: 0, frames: 0 };
    current.count++;
    if (typeof scene.frames === "number") current.frames += scene.frames;
    stats.set(scene.production_id, current);
  }
  return data({ items: (items.data ?? []).map((item) => ({ ...item, stats: stats.get(item.id) })) }, { headers });
}
export async function action({ request }: Route.ActionArgs) {
  const { supabase, headers } = await requireAdmin(request);
  if (request.headers.get("origin") !== new URL(request.url).origin)
    throw new Response("Invalid origin", { status: 403, headers });
  const f = await request.formData(),
    intent = f.get("intent"),
    id = String(f.get("id") ?? "");
  try {
    if (intent === "archive" || intent === "restore") {
      const { error } = await supabase
        .from("productions")
        .update({
          archived_at: intent === "archive" ? new Date().toISOString() : null,
        })
        .eq("id", id);
      if (error) throw new Error(error.message);
      return redirect("/admin/productions", { headers });
    }
    let p = createProduction(
      String(f.get("title") ?? "").trim() || "Untitled production",
    );
    if (intent === "duplicate") {
      const { data: archive, error } = await supabase.rpc("studio_load", {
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
    } else if (intent !== "create") throw new Error("Unknown operation");
    const { error } = await supabase.rpc("studio_save", {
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
    parts.push(`${width} � ${height}`, `${width / a}:${height / a}`);
  }
  return parts.join(" � ");
}

export default function Productions({ loaderData, actionData }: Route.ComponentProps) {
  const [search, setSearch] = useState("");
  const [archived, setArchived] = useState(false);
  const [mode, setMode] = useState("");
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
  const items = loaderData.items.filter((item) => Boolean(item.archived_at) === archived &&
    (!mode || (item.settings as { mode?: string } | null)?.mode === mode) &&
    `${item.title} ${item.description ?? ""}`.toLowerCase().includes(search.trim().toLowerCase()));
  return <main className={adminPage}>
    <PageHeading title="Productions" description="Manage the productions available in Unified Studio."
      actions={<button className={adminPrimary} type="button" aria-expanded={create} onClick={() => setCreate(true)}>New production</button>} />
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
      <SearchCombobox label="Production mode" value={mode} empty="All modes" onSelect={setMode}
        options={[["timeline", "Timeline"], ["interactive", "Interactive"], ["hybrid", "Hybrid"]]} />
      <div className="flex gap-1" aria-label="Archive filter">
        {[false, true].map((value) => <button key={String(value)} className={adminButton + (archived === value ? " bg-soft" : "")}
          aria-pressed={archived === value} onClick={() => setArchived(value)}>{value ? "Archived" : "Active"}</button>)}
      </div>
      <p className="ml-auto text-sm text-muted" aria-live="polite">{items.length} found</p>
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
          </div>
          {item.description && <p className="mt-1 line-clamp-2 text-sm text-muted">{item.description}</p>}
          <p className="mt-1 text-xs text-muted">{formatMetadata(item.settings, item.stats)}</p>
          <p className="mt-1 text-xs text-muted">Edited {dateFormat.format(new Date(item.updated_at))}</p>
        </div>
        {!archived && <Link className={adminPrimary} to={`/admin/studio?id=${encodeURIComponent(item.id)}`}>Open Studio</Link>}
        <details className="relative">
          <summary className="list-none cursor-pointer rounded-md p-2 text-muted hover:bg-soft" aria-label={"Actions for " + item.title}><MoreHorizontal size={18} /></summary>
          <Form method="post" className="absolute right-0 z-10 mt-1 grid min-w-36 gap-1 rounded-lg border border-border bg-surface p-1 shadow-lg" onSubmit={(event) => {
            if (((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement)?.value === "archive" &&
              !window.confirm("Archive this production?")) event.preventDefault();
          }}>
            <input type="hidden" name="id" value={item.id} />
            {!archived && <button className={adminButton} disabled={busy} name="intent" value="duplicate">Duplicate</button>}
            <button className={adminButton} disabled={busy} name="intent" value={archived ? "restore" : "archive"}>
              {archived ? "Restore" : "Archive"}
            </button>
          </Form>
        </details>
      </article>)}
    </div>}
  </main>;
}
