import { useState } from "react";
import { Form, Link, useSearchParams } from "react-router";
import { ChevronRight, Grid2X2, Image, List, MoreHorizontal, Search } from "lucide-react";
import { artworkUrl } from "../../catalogue/artwork";
import { editionActive, productionLinks, sectionFor, type Entry, type Kind } from "../../catalogue/model";
import { Avatar } from "./catalogue-media";
import { SearchCombobox } from "./management-interactions";
import { adminButton, adminInput, adminSurface, EmptyState, Status } from "./management-ui";

export const entryStatus = (entry: Entry) => entry.archived_at ? "Archived" : entry.published_id ? "Published" : "Draft";
export const managementDate = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });
const pageSize = 24;
const entryTypes = ["definition", "concept", "law", "formula", "term"];

export function ArtworkTile({ source, poster = false }: { source?: string | null; poster?: boolean }) {
  const url = artworkUrl(source ?? "");
  const [failed, setFailed] = useState("");
  return <div className={(poster ? "aspect-[2/3]" : "aspect-video") + " grid w-full place-items-center overflow-hidden bg-soft text-muted"}>
    {url && failed !== url ? <img src={url} loading="lazy" alt="" referrerPolicy="no-referrer" onError={() => setFailed(url)} className="size-full object-cover" /> : <Image aria-label="No artwork" size={24} />}
  </div>;
}

export function CatalogueListing({ entries, kind, title, busy }: {
  entries: Entry[]; kind: Kind; title: string; busy: boolean;
}) {
  const [params, setParams] = useSearchParams();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const query = params.get("q") ?? "";
  const archived = params.has("archived");
  const subject = params.get("subject") ?? "";
  const topic = params.get("topic") ?? "";
  const type = params.get("type") ?? "";
  const sort = params.get("sort") ?? "";
  const state = params.get("status") ?? "";
  const path = "/admin/" + sectionFor(kind);
  const hasArtwork = ["flow", "journey", "edition"].includes(kind);
  const gridCapable = hasArtwork || kind === "subject";
  const grid = gridCapable && params.get("view") !== "list";
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const searchable = (entry: Entry) => {
    const draft = entry.draft;
    return (!type || ("entryType" in draft && draft.entryType === type)) &&
      (!subject || ("subject" in draft && draft.subject === subject)) &&
      (!topic || ("topic" in draft && draft.topic === topic)) &&
      (!state || (state === "published" ? !!entry.published_id : !entry.published_id)) &&
      [draft.title, entry.slug, draft.description, "body" in draft ? draft.body : ""].join(" ").toLowerCase().includes(query.trim().toLowerCase());
  };
  const candidates = entries.filter((entry) => entry.kind === kind && Boolean(entry.archived_at) === archived);
  const matches = candidates.filter(searchable);
  const matchIds = new Set(matches.map((entry) => entry.id));
  const visible = new Set(matchIds);
  if (kind === "topic") for (const entry of matches) {
    let parent = entry.parent_id;
    while (parent && !visible.has(parent)) {
      const ancestor = byId.get(parent);
      if (ancestor?.kind !== "topic" || Boolean(ancestor.archived_at) !== archived) break;
      visible.add(parent);
      parent = ancestor.parent_id;
    }
  }
  const ordered = candidates.filter((entry) => visible.has(entry.id));
  if (sort === "title") ordered.sort((a, b) => a.draft.title.localeCompare(b.draft.title));
  if (sort === "recent") ordered.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const branches = new Map<string | null, Entry[]>();
  for (const entry of ordered) {
    const parent = kind === "topic" && entry.parent_id && visible.has(entry.parent_id) ? entry.parent_id : null;
    const branch = branches.get(parent) ?? [];
    branch.push(entry);
    branches.set(parent, branch);
  }
  const roots = branches.get(null) ?? [];
  const pages = Math.max(1, Math.ceil(roots.length / pageSize));
  const requestedPage = Number(params.get("page"));
  const page = Number.isInteger(requestedPage) ? Math.max(1, Math.min(pages, requestedPage)) : 1;
  const current = roots.slice((page - 1) * pageSize, page * pageSize);
  const filtering = Boolean(query.trim() || state);
  function filter(key: string, value: string) {
    const next = new URLSearchParams(params);
    next.delete("page");
    next.delete("feedback");
    if (key === "subject") next.delete("topic");
    if (value) next.set(key, value); else next.delete(key);
    setParams(next, { replace: true, preventScrollReset: true });
  }
  function row(entry: Entry, depth = 0) {
    const draft = entry.draft;
    const descendants = branches.get(entry.id) ?? [];
    const open = filtering || expanded.has(entry.id);
    const edit = new URLSearchParams(params);
    edit.delete("feedback");
    edit.set("id", entry.id);
    const taxonomy = ["subject", "topic"].flatMap((key) => {
      const id = (draft as { subject?: string; topic?: string })[key as "subject" | "topic"];
      return id ? byId.get(id)?.draft.title ?? [] : [];
    });
    const count = kind === "subject" || kind === "topic"
      ? entries.filter((item) => !item.archived_at && (item.parent_id === entry.id ||
        ("subject" in item.draft && item.draft.subject === entry.id) || ("topic" in item.draft && item.draft.topic === entry.id))).length
      : kind === "journey" ? entries.filter((item) => item.kind === "journey-item" && item.parent_id === entry.id && !item.archived_at).length
      : productionLinks(draft).length;
    return <li key={entry.id} className={grid ? adminSurface + " min-w-0 rounded-xl" : "min-w-0 border-b border-border last:border-b-0"}>
      {grid && hasArtwork && <Link aria-label={"Edit " + draft.title} to={path + "?" + edit} className="block overflow-hidden rounded-t-xl">
        <ArtworkTile source={"artwork" in draft ? draft.artwork : undefined} poster={kind === "journey"} />
      </Link>}
      <div className="flex items-start gap-3 p-4" style={depth ? { paddingInlineStart: 16 + Math.min(depth, 6) * 14 } : undefined}>
        {kind === "topic" && <button type="button" disabled={!descendants.length || filtering}
          className="mt-2 rounded p-0.5 text-muted hover:bg-soft disabled:opacity-30"
          aria-label={(open ? "Collapse " : "Expand ") + draft.title} aria-expanded={open}
          onClick={() => setExpanded((prior) => { const next = new Set(prior); if (next.has(entry.id)) next.delete(entry.id); else next.add(entry.id); return next; })}>
          <ChevronRight size={16} className={open ? "rotate-90" : ""} />
        </button>}
        {(kind === "subject" || kind === "topic") && <Avatar source={"avatar" in draft ? draft.avatar : undefined} title={draft.title} />}
        {!grid && hasArtwork && <div className="w-14 shrink-0 overflow-hidden rounded"><ArtworkTile source={"artwork" in draft ? draft.artwork : undefined} /></div>}
        <div className="min-w-0 flex-1">
          <Link to={path + "?" + edit} className="break-words font-semibold hover:underline">{draft.title}</Link>
          {(draft.description || "body" in draft) && <p className="mt-1 line-clamp-2 text-sm text-muted">{draft.description || ("body" in draft && draft.body)}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
            <Status tone={entry.published_id ? "positive" : "neutral"}>{entryStatus(entry)}</Status>
            {taxonomy.map((name, index) => <span key={index}>{name}</span>)}
            {"entryType" in draft && <span className="capitalize">{draft.entryType}</span>}
            {"presentation" in draft && <span className="capitalize">{draft.presentation}</span>}
            {"releaseAt" in draft && draft.releaseAt && <span>Releases {managementDate.format(new Date(draft.releaseAt))}</span>}
            {(kind === "subject" || kind === "topic") && <span>{count} related entries</span>}
            {(kind === "journey" || kind === "flow") && <span>{count} productions</span>}
            {kind === "flow" && <time dateTime={entry.updated_at}>Edited {managementDate.format(new Date(entry.updated_at))}</time>}
            {"startsAt" in draft && <span>{editionActive(draft, Date.now()) ? "Active schedule" : !draft.active ? "Disabled" :
              draft.endsAt && Date.parse(draft.endsAt) <= Date.now() ? "Expired" : "Upcoming"}</span>}
          </div>
        </div>
        <details className="relative shrink-0">
          <summary aria-label={"Actions for " + draft.title} className="list-none cursor-pointer rounded-md p-1.5 hover:bg-soft"><MoreHorizontal size={18} /></summary>
          <Form method="post" action={path + "?" + params} className="absolute right-0 z-10 mt-1 grid min-w-36 gap-1 rounded-lg border border-border bg-surface p-1 shadow-lg"
            onSubmit={(event) => {
              const intent = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value");
              if ((intent === "archive" || intent === "unpublish") && !window.confirm(intent === "archive"
                ? "Delete this entry from active use? Linked entries are protected and the archive can be restored."
                : "Remove the current publication?")) event.preventDefault();
            }}>
            <input type="hidden" name="listing" value="1" />
            <input type="hidden" name="id" value={entry.id} />
            <input type="hidden" name="version" value={entry.version} />
            <Link className={adminButton} to={path + "?" + edit}>{entry.archived_at ? "View" : "Edit"}</Link>
            {entry.archived_at ? <button className={adminButton} name="intent" value="restore" disabled={busy}>Restore</button> : <>
              <button className={adminButton} name="intent" value="publish" disabled={busy}>{entry.published_id ? "Publish update" : "Publish"}</button>
              {entry.published_id && <button className={adminButton} name="intent" value="unpublish" disabled={busy}>Unpublish</button>}
              <button className={adminButton} name="intent" value="archive" disabled={busy}>Delete…</button>
            </>}
          </Form>
        </details>
      </div>
      {open && descendants.length > 0 && <ul>{descendants.map((child) => row(child, depth + 1))}</ul>}
    </li>;
  }
  const create = new URLSearchParams(params);
  create.delete("feedback");
  create.set("id", "new");
  return <>
    <div className="mb-4 flex flex-wrap items-end gap-3 rounded-xl border border-border bg-surface p-3">
      <label className="min-w-44 flex-1 text-sm font-medium">Search {title.toLowerCase()}
        <span className="relative block"><Search size={16} className="absolute left-3 top-2.5 text-muted" />
          <input type="search" className={adminInput + " pl-9"} value={query} onChange={(event) => filter("q", event.target.value)} placeholder="Search by title or description" />
        </span>
      </label>
      {(kind === "topic" || kind === "library") && <SearchCombobox label="Subject" value={subject} empty="All subjects" onSelect={(value) => filter("subject", value)}
        options={entries.filter((item) => item.kind === "subject").map((item) => [item.id, item.draft.title])} />}
      {kind === "library" && <>
        <SearchCombobox label="Topic" value={topic} empty="All topics" onSelect={(value) => filter("topic", value)}
          options={entries.filter((item) => item.kind === "topic" && (!subject || ("subject" in item.draft && item.draft.subject === subject))).map((item) => [item.id, item.draft.title])} />
        <SearchCombobox label="Category" value={type} empty="All categories" onSelect={(value) => filter("type", value)} options={entryTypes.map((value) => [value, value])} />
      </>}
      <label className="text-sm font-medium">Status
        <select className={adminInput} value={archived ? "archived" : state} onChange={(event) => {
          const next = new URLSearchParams(params);
          next.delete("page"); next.delete("status"); next.delete("archived");
          if (event.target.value === "archived") next.set("archived", "1");
          else if (event.target.value) next.set("status", event.target.value);
          setParams(next, { replace: true });
        }}>
          <option value="">All active</option><option value="draft">Draft</option><option value="published">Published</option><option value="archived">Archived</option>
        </select>
      </label>
      <label className="text-sm font-medium">Sort
        <select className={adminInput} value={sort} onChange={(event) => filter("sort", event.target.value)}>
          <option value="">Catalogue order</option><option value="title">Title</option><option value="recent">Recently edited</option>
        </select>
      </label>
      {gridCapable && <div className="flex rounded-md border border-border p-0.5" role="group" aria-label="Layout">
        <button type="button" aria-pressed={grid} aria-label="Grid view" className={grid ? adminButton.replace("bg-surface", "bg-accent/15") : adminButton} onClick={() => filter("view", "")}><Grid2X2 size={16} /></button>
        <button type="button" aria-pressed={!grid} aria-label="List view" className={!grid ? adminButton.replace("bg-surface", "bg-accent/15") : adminButton} onClick={() => filter("view", "list")}><List size={16} /></button>
      </div>}
    </div>
    <p aria-live="polite" className="mb-3 text-sm text-muted">{matches.length} {matches.length === 1 ? "entry" : "entries"}</p>
    {current.length ? <ul className={grid ? "grid grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] gap-4" : adminSurface}>
      {current.map((entry) => row(entry))}
    </ul> : <EmptyState title={archived ? "No archived entries found" : "No entries found"} to={archived ? undefined : path + "?" + create} action="Create entry">
      {filtering || subject || topic || type ? "Try changing the search or filters." : archived ? "Archived entries appear here." : "Create the first entry in this catalogue."}
    </EmptyState>}
    {pages > 1 && <nav aria-label="Catalogue pages" className="mt-4 flex items-center justify-end gap-3 text-sm">
      <button type="button" className={adminButton} disabled={page === 1} onClick={() => filter("page", String(page - 1))}>Previous</button>
      <span>Page {page} of {pages}</span>
      <button type="button" className={adminButton} disabled={page === pages} onClick={() => filter("page", String(page + 1))}>Next</button>
    </nav>}
  </>;
}

