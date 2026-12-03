import { Avatar, AvatarEditor, ArtworkEditor } from "../../components/admin/catalogue-media";
import { adminButton, adminInput, adminPage, adminPrimary, adminSurface, PageHeading, Status } from "../../components/admin/management-ui";
import { artworkUrl, slugify } from "../../catalogue/artwork";
import { data, Form, Link, redirect, useNavigation, useSubmit } from "react-router";
import { useEffect, useState } from "react";
import { z } from "zod";
import type { Route } from "./+types/catalogue";
import { requireAdmin } from "../../lib/admin.server";
import { editionActive, sections, type Draft, type Entry, type Kind, type ProductionLink, type Section } from "../../catalogue/model";
import { draftError, productionChoices, publicationManifest, readCatalogue, readForm, validateRelationships, validateArtwork } from "../../catalogue/store.server";

function sectionOf(section: string | undefined): Section {
  if (!section || !Object.hasOwn(sections, section)) throw new Response("Catalogue page not found", { status: 404 });
  return section as Section;
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const { supabase, headers } = await requireAdmin(request);
  const section = sectionOf(params.section);
  const url = new URL(request.url);
  try {
    const entries = await readCatalogue(supabase);
    const choices = section === "flow" || section === "journeys"
      ? await productionChoices(supabase) : { productions: [], revisions: [] };
    const editId = url.searchParams.get("item") ?? url.searchParams.get("id");
    const edit = entries.find((entry) => editId ? entry.id === editId : section === "settings" && entry.kind === "settings");
    const published = edit?.published_id ? await supabase.from("catalogue_publications").select("draft_version")
      .eq("id", edit.published_id).eq("entry_id", edit.id).maybeSingle() : null;
    if (published?.error) throw new Error(published.error.message);
    const publishedVersion = published?.data?.draft_version as number | undefined;
    return data({ section, entries, ...choices, publishedVersion, id: url.searchParams.get("id"), item: url.searchParams.get("item"),
      query: url.searchParams.get("q") ?? "", archived: url.searchParams.has("archived"), error: null }, { headers });
  } catch (error) {
    return data({ section, entries: [], productions: [], revisions: [], id: null, item: null,
      query: "", archived: false, publishedVersion: undefined, error: draftError(error) }, { headers, status: 503 });
  }
}

export async function action({ request, params }: Route.ActionArgs) {
  const { supabase, headers } = await requireAdmin(request);
  const section = sectionOf(params.section);
  if (request.headers.get("origin") !== new URL(request.url).origin)
    return data({ error: "Invalid request origin." }, { status: 403, headers });
  try {
    const form = await request.formData();
    const intent = z.enum(["save", "publish", "unpublish", "archive", "restore", "reorder"]).parse(form.get("intent") ?? "save");
    const id = z.uuid().nullable().parse(form.get("id") || null);
    const kind = section === "journeys" && form.get("kind") === "journey-item" ? "journey-item" : sections[section].kind;
    const entries = await readCatalogue(supabase);
    const current = id ? entries.find((entry) => entry.id === id && entry.kind === kind) : undefined;
    if (id && (!current || Number(form.get("version")) !== current.version))
      throw new Error("This entry changed. Reload the page before editing it.");
    if (intent === "reorder") {
      if (!current || current.kind !== "journey-item" || !current.parent_id || current.archived_at)
        throw new Error("Choose an active Journey association.");
      const target = z.uuid().parse(form.get("target"));
      const items = entries.filter((row) => row.parent_id === current.parent_id && row.kind === "journey-item" && !row.archived_at);
      const index = items.findIndex((row) => row.id === target);
      if (index < 0) throw new Error("The destination association is unavailable.");
      const ordered = items.filter((row) => row.id !== current.id);
      ordered.splice(index, 0, current);
      const results = await Promise.all(ordered.map(async (row, position) => {
        if (row.position === position) return true;
        const result = await supabase.from("catalogue_entries")
          .update({ position, version: row.version + 1, updated_at: new Date().toISOString() })
          .eq("id", row.id).eq("version", row.version).select("id").maybeSingle();
        return !result.error && !!result.data;
      }));
      if (results.some((ok) => !ok)) throw new Error("An association changed while reordering. Reload and check the draft order.");
    } else if (intent === "publish" && current) {
      const manifest = await publicationManifest(supabase, current, entries);
      const { error } = await supabase.rpc("catalogue_publish", { p_id: current.id, p_expected: current.version, p_manifest: manifest });
      if (error) throw new Error(error.message);
    } else if (intent !== "save" && current) {
      if (intent === "archive" && (current.kind === "subject" || current.kind === "topic") &&
          entries.some((entry) => !entry.archived_at && (entry.parent_id === current.id ||
            ("subject" in entry.draft && entry.draft.subject === current.id))))
        throw new Error("Move or archive the entries associated with this subject or topic first.");
      const update = intent === "unpublish" ? { published_id: null } :
        intent === "archive" ? { archived_at: new Date().toISOString(), published_id: null } : { archived_at: null };
      const { data: row, error } = await supabase.from("catalogue_entries")
        .update({ ...update, version: current.version + 1, updated_at: new Date().toISOString() })
        .eq("id", current.id).eq("version", current.version).select("id").maybeSingle();
      if (error || !row) throw new Error(error?.message ?? "The entry changed. Reload before retrying.");
    } else if (intent === "save") {
      if (current?.archived_at) throw new Error("Restore the entry before editing it.");
      const next = readForm(kind, form);
      validateRelationships({ ...next, kind, id: current?.id }, entries);
      await validateArtwork(supabase, next.draft);
      const saved = current
        ? await supabase.from("catalogue_entries")
          .update({ ...next, updated_at: new Date().toISOString(), version: current.version + 1 })
          .eq("id", current.id).eq("version", current.version).select("id").maybeSingle()
        : await supabase.from("catalogue_entries").insert({ ...next, kind }).select("id").single();
      if (saved.error || !saved.data)
        throw new Error(saved.error?.code === "23505" ? "That slug is already in use." : saved.error?.message ?? "The entry changed. Reload before retrying.");
      const query = kind === "journey-item"
        ? new URLSearchParams({ id: next.parent_id!, item: saved.data.id }) : new URLSearchParams({ id: saved.data.id });
      return redirect(`/admin/${section}?${query}`, { headers });
    } else throw new Error("Save a draft before changing its publication status.");
    const query = new URLSearchParams();
    if (intent === "archive") query.set("archived", "1");
    if (current?.kind === "journey-item" && current.parent_id) {
      query.set("id", current.parent_id);
      query.set("item", current.id);
    } else if (current) query.set("id", current.id);
    return redirect(`/admin/${section}?${query}`, { headers });
  } catch (error) {
    return data({ error: draftError(error) }, { status: 400, headers });
  }
}

const input = adminInput;
const button = adminButton;
function localDateTime(value: unknown) {
  if (typeof value !== "string") return "";
  const instant = Date.parse(value);
  return Number.isFinite(instant) ? new Date(instant + 330 * 60_000).toISOString().slice(0, 16) : "";
}
function topicPath(entry: Entry, entries: Entry[]) {
  const ancestors: string[] = [];
  const seen = new Set([entry.id]);
  let parent = entry.parent_id;
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const item = entries.find((candidate) => candidate.id === parent);
    if (!item) break;
    ancestors.unshift(item.draft.title);
    parent = item.parent_id;
  }
  return ancestors.join(" / ");
}
const status = (entry: Entry) => entry.archived_at ? "Archived" : entry.published_id ? "Published" : "Draft";

export default function Catalogue({ loaderData: state, actionData }: Route.ComponentProps) {
  const { section, entries, id, item, query, archived } = state;
  const { kind, title } = sections[section];
  const settings = section === "settings";
  const selected = entries.find((entry) => entry.kind === kind && (settings || entry.id === id));
  const children = selected && kind === "journey"
    ? entries.filter((entry) => entry.kind === "journey-item" && entry.parent_id === selected.id) : [];
  const child = children.find((entry) => entry.id === item);
  const editingChild = !!selected && kind === "journey" && (item === "new" || !!child);
  const editing = editingChild ? child : selected;
  const editKind = editingChild ? "journey-item" : kind;
  const base = `/admin/${section}`;
  const [entryType, setEntryType] = useState("");
  const results = entries.filter((entry) => entry.kind === kind && (!entryType || ("entryType" in entry.draft && entry.draft.entryType === entryType)) && !!entry.archived_at === archived &&
    `${entry.draft.title} ${entry.slug} ${entry.draft.description}`.toLowerCase().includes(query.toLowerCase()));
  const busy = useNavigation().state !== "idle";
  const submit = useSubmit();
  const [dragged, setDragged] = useState<string | null>(null);
  const activeChildren = children.filter((row) => !row.archived_at);
  function move(entry: Entry, target?: Entry) {
    if (busy || !target || target.id === entry.id) return;
    submit({ intent: "reorder", kind: "journey-item", id: entry.id, version: String(entry.version),
      target: target.id }, { method: "post" });
  }
  const showEditor = settings || !!selected || id === "new";
  return <main className={adminPage}>
    <PageHeading title={title} description={{
      subjects: "Organize the main areas of knowledge.", topics: "Organize concepts within subjects.",
      flow: "Pair short summaries with interactive explorations.", journeys: "Manage cinematic releases and their production lineup.",
      library: "Edit contextual explanations and scientific terminology.", editions: "Schedule artwork and theme changes for Journey releases.",
      settings: "Manage platform identity, languages and visibility.",
    }[section]} actions={!settings && <Link className={adminPrimary} to={base + "?id=new"}>New {kind === "library" ? "entry" : kind === "flow" ? "Flow" : kind}</Link>} />
    {state.error && <p role="alert" className="rounded border border-border bg-surface p-4">{state.error}</p>}
    {!state.error && <div className={settings ? "max-w-3xl" : "grid gap-4 lg:grid-cols-[minmax(15rem,1fr)_minmax(0,2fr)]"}>
      {!settings && <aside className="self-start rounded border border-border bg-surface p-3">
        <Form method="get" className="mb-3 flex gap-1">
          <input className={input} name="q" defaultValue={query} aria-label={`Search ${title}`} placeholder="Search" />
          {archived && <input type="hidden" name="archived" value="1" />}
          <button className={button}>Search</button>
        </Form>
        <Link className="mb-3 inline-block text-sm text-accent" to={archived ? base : base + "?archived=1"}>
          {archived ? "Show active entries" : "Show archived entries"}
        </Link>
        {kind === "library" && <label className="mb-3 block text-sm">Entry type
          <select className={input} value={entryType} onChange={(e) => setEntryType(e.target.value)}>
            <option value="">All types</option>
            {["definition", "concept", "law", "formula", "term"].map((type) => <option key={type}>{type}</option>)}
          </select>
        </label>}
        <ul className="max-h-[60vh] divide-y divide-border overflow-auto">
          {results.map((entry) => <li key={entry.id}>
            <Link className={`block rounded px-2 py-2 hover:bg-soft ${selected?.id === entry.id ? "bg-soft" : ""}`}
              to={`${base}?id=${entry.id}${archived ? "&archived=1" : ""}`}>
              <div className="flex items-start gap-2">
                {(kind === "subject" || kind === "topic") && <Avatar source={"avatar" in entry.draft ? entry.draft.avatar : undefined} title={entry.draft.title} />}
                {"artwork" in entry.draft && artworkUrl(entry.draft.artwork) && <img alt="" loading="lazy"
                  referrerPolicy="no-referrer" src={artworkUrl(entry.draft.artwork)} className="h-12 w-16 shrink-0 rounded-md bg-soft object-cover" />}
                <div className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">{entry.draft.title}</span>
                  <span className="block truncate text-xs text-muted">
                    {"presentation" in entry.draft ? `${entry.draft.presentation} · ${entries.filter((row) => row.parent_id === entry.id && !row.archived_at).length} productions`
                      : "entryType" in entry.draft ? entry.draft.entryType : entry.slug}
                  </span>
                  {"body" in entry.draft && <span className="line-clamp-2 text-xs text-muted">{entry.draft.body}</span>}
                  {kind === "topic" && entry.parent_id && <span className="block text-xs text-muted">{topicPath(entry, entries)}</span>}
                </div>
                <Status tone={entry.published_id ? "positive" : "neutral"}>{status(entry)}</Status>
              </div>
            </Link>
          </li>)}
        </ul>
        {!results.length && <p className="text-sm text-muted">No matching entries.</p>}
      </aside>}
      <div className="min-w-0 space-y-3">
        {actionData?.error && <p role="alert" className="whitespace-pre-wrap rounded border border-border p-3 text-sm">{actionData.error}</p>}
        {showEditor ? <>
          {selected && kind === "journey" && <section className="rounded border border-border bg-surface p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-medium">Associated productions</h2>
              <Link className={button} to={`${base}?id=${selected.id}`}>Journey details</Link>
              {!selected.archived_at && <Link className={button} to={`${base}?id=${selected.id}&item=new`}>Attach production</Link>}
            </div>
            <ol className="mt-2 space-y-1">
              {children.map((entry) => {
                const index = activeChildren.findIndex((row) => row.id === entry.id);
                return <li key={entry.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2 text-sm"
                  draggable={!busy && index >= 0}
                  onDragStart={(event) => { setDragged(entry.id); event.dataTransfer.setData("text/plain", entry.id); }}
                  onDragEnd={() => setDragged(null)}
                  onDragOver={(event) => { if (dragged && index >= 0) event.preventDefault(); }}
                  onDrop={(event) => {
                    event.preventDefault();
                    const moving = activeChildren.find((row) => row.id === dragged);
                    setDragged(null);
                    if (moving && index >= 0) move(moving, entry);
                  }}>
                  <Link className="min-w-0 flex-1 break-words font-medium hover:underline" to={`${base}?id=${selected.id}&item=${entry.id}`}>{entry.draft.title}</Link>
                  <Status tone={entry.published_id ? "positive" : "neutral"}>{status(entry)}</Status>
                  {index >= 0 && <>
                    <button type="button" className={button} disabled={busy || index === 0}
                      aria-label={"Move " + entry.draft.title + " up"} onClick={() => move(entry, activeChildren[index - 1])}>Up</button>
                    <button type="button" className={button} disabled={busy || index === activeChildren.length - 1}
                      aria-label={"Move " + entry.draft.title + " down"} onClick={() => move(entry, activeChildren[index + 1])}>Down</button>
                  </>}
                </li>;
              })}
            </ol>
            {!children.length && <p className="mt-2 text-sm text-muted">Attach a production to create this Journey’s first entry.</p>}
          </section>}
          <Editor key={editing ? `${editing.id}:${editing.version}` : editKind} entry={editing} kind={editKind} entries={entries}
            productionOptions={state.productions} revisionOptions={state.revisions}
            parent={editingChild ? selected?.id : undefined} busy={busy} publishedVersion={state.publishedVersion}
            newPosition={editingChild ? Math.max(-1, ...children.map((row) => row.position)) + 1 : 0} />
        </> : <p className="rounded border border-border bg-surface p-4 text-sm text-muted">Select an entry to edit its draft and publication.</p>}
      </div>
    </div>}
  </main>;
}
type ProductionOption = { id: string; title: string };
type RevisionOption = { id: string; production_id: string; label: string | null; version: number };

function Editor({ entry, kind, entries, productionOptions, revisionOptions, parent, busy, publishedVersion, newPosition }: {
  entry?: Entry; kind: Kind; entries: Entry[]; productionOptions: ProductionOption[];
  revisionOptions: RevisionOption[]; parent?: string; busy: boolean; publishedVersion?: number; newPosition: number;
}) {
  const defaults = (entry?.draft ?? {}) as Draft & Record<string, unknown>;
  const [dirty, setDirty] = useState(false);
  const [slug, setSlug] = useState(entry?.slug ?? "");
  const [customSlug, setCustomSlug] = useState(!!entry);
  const changed = () => setDirty(true);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const [theme, setTheme] = useState({
    accent: String(defaults.accent ?? ""), page: String(defaults.page ?? ""), text: String(defaults.text ?? ""),
  });
  const live = (type: Kind) => entries.filter((item) => item.kind === type && !item.archived_at && item.id !== entry?.id);
  const taxonomy = ["flow", "journey", "library"].includes(kind);
  const field = (label: string, name: string, options: { required?: boolean; type?: string; fallback?: string; multiline?: boolean } = {}) =>
    <label className="block text-sm">{label}{options.multiline
      ? <textarea className={input} name={name} rows={4} required={options.required} defaultValue={String(defaults[name] ?? options.fallback ?? "")} />
      : <input className={input} name={name} type={options.type ?? "text"} required={options.required}
        min={options.type === "number" ? 1 : undefined}
        onChange={name === "title" ? (event) => { if (!customSlug) setSlug(slugify(event.target.value)); } : undefined}
        defaultValue={options.type === "datetime-local" ? localDateTime(defaults[name]) : String(defaults[name] ?? options.fallback ?? "")} />}
    </label>;
  const flag = (label: string, name: string, initial = true) => <label className="flex items-center gap-2 text-sm">
    <input type="checkbox" name={name} defaultChecked={typeof defaults[name] === "boolean" ? !!defaults[name] : initial} />{label}
  </label>;
  const select = (label: string, name: string, options: [string, string][], initial = "", required = false) =>
    <label className="block text-sm">{label}<select className={input} name={name} required={required}
      defaultValue={String(defaults[name] ?? initial)}>
      {!required && <option value="">None</option>}
      {required && !initial && <option value="">Choose</option>}
      {options.map(([value, caption]) => <option key={value} value={value}>{caption}</option>)}
    </select></label>;

  const choices = (type: Kind): [string, string][] => live(type).map((item) => [item.id, item.draft.title]);
  const production = (label: string, name: string) => <ProductionSelect label={label} name={name}
    value={defaults[name] as ProductionLink | undefined} options={productionOptions} revisions={revisionOptions} />;
  return <Form method="post" onChange={(e) => { if (!(e.target instanceof HTMLInputElement && e.target.type === "search")) changed(); }} className={adminSurface + " space-y-4 p-4 sm:p-5"}
    onSubmit={(event) => {
      const intent = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value;
      const prompt = intent === "archive" ? (kind === "journey-item" ? "Remove this production from the Journey?" : "Archive this entry?")
        : intent === "unpublish" ? "Remove the current publication?" : null;
      if (prompt && !window.confirm(prompt)) event.preventDefault();
    }}>
    <input type="hidden" name="id" value={entry?.id ?? ""} />
    <input type="hidden" name="version" value={entry?.version ?? ""} />
    <input type="hidden" name="kind" value={kind} />
    {parent && <input type="hidden" name="parent" value={parent} />}
    <div className="flex items-center justify-between">
      <h2 className="font-semibold">{entry ? entry.draft.title : kind === "settings" ? "Platform identity" : kind === "journey-item" ? "Attach production" : `New ${kind}`}</h2>
      {dirty && <Status tone="warning">Unsaved changes</Status>}
      {entry && <span className="text-xs text-muted">{status(entry)} · Version {entry.version}</span>}
    </div>
    <fieldset disabled={busy || !!entry?.archived_at} className="space-y-3">
      {field(kind === "settings" ? "Platform name" : "Title", "title", { required: true, fallback: kind === "settings" ? "Wisnip" : "" })}
      {field(kind === "journey" ? "Synopsis" : "Description", "description", { multiline: true })}
      {kind !== "settings" && <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">Slug <input className={input} name="slug" required pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={100} value={slug} onChange={(event) => { setCustomSlug(true); setSlug(event.target.value); }} /></label>
        <label className="text-sm">Order <input className={input} name="position" type="number" min={0} defaultValue={entry?.position ?? newPosition} /></label>
      </div>}
      {(taxonomy || kind === "topic") && <SearchSelect label="Subject" name="subject"
        options={choices("subject")} initial={String(defaults.subject ?? "")} required={kind === "topic"} />}
      {taxonomy && <SearchSelect label="Topic" name="topic" options={choices("topic")} initial={String(defaults.topic ?? "")} />}
      {kind === "topic" && <SearchSelect label="Parent topic" name="parent" options={choices("topic")} initial={entry?.parent_id ?? ""} />}
      {(kind === "topic" || kind === "subject") && <>
        {flag("Visible", "visible")}<AvatarEditor initial={String(defaults.avatar ?? "")} changed={changed} />
      </>}
      {["flow", "journey", "journey-item", "edition"].includes(kind) &&
        <ArtworkEditor label={kind === "journey" ? "Poster" : kind === "flow" ? "Thumbnail" : "Artwork"}
          name="artwork" ratio={kind === "journey" ? "2 / 3" : "16 / 9"}
          initial={String(defaults.artwork ?? "")} changed={changed} />}
      {kind === "flow" && <>{production("Summary production", "summary")}{production("Exploration production", "exploration")}</>}
      {kind === "journey" && <>
        <ArtworkEditor label="Banner" name="banner" ratio="3 / 1" initial={String(defaults.banner ?? "")} changed={changed} />
        {select("Presentation", "presentation", [["movie", "Movie"], ["collection", "Movie collection"], ["episodic", "Episodic"]], "movie", true)}
      </>}
      {kind === "journey-item" && <>{production("Production", "production")}
        <div className="grid grid-cols-3 gap-2">
          {field("Season", "season", { type: "number" })}{field("Episode", "episode", { type: "number" })}{field("Movie", "movie", { type: "number" })}
        </div>
      </>}
      {(kind === "journey" || kind === "journey-item") && <>
        {production("Trailer", "trailer")}{field("Release date and time (IST)", "releaseAt", { type: "datetime-local" })}
      </>}
      {kind === "library" && <>
        {select("Entry type", "entryType", ["definition", "concept", "law", "formula", "term"].map((value) => [value, value]), "definition", true)}
        {field("Explanation", "body", { multiline: true, required: true })}
        <label className="block text-sm">Related entries
          <select name="related" className={input} multiple defaultValue={(defaults.related as string[]) ?? []}>
            {choices("library").map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        {entry && <p className="break-all text-xs text-muted">Stable library reference · {entry.id}</p>}
      </>}
      {kind === "edition" && <>
        {select("Journey", "journey", choices("journey"), "", true)}
        {field("Activation time (IST)", "startsAt", { type: "datetime-local" })}
        {field("Expiration time (IST)", "endsAt", { type: "datetime-local" })}
        {flag("Enable edition", "active", false)}
        {entry && "startsAt" in entry.draft && <Status tone={editionActive(entry.draft, Date.now()) ? "positive" : "neutral"}>
          {editionActive(entry.draft, Date.now()) ? "Active schedule" : !entry.draft.active ? "Disabled"
            : entry.draft.endsAt && Date.parse(entry.draft.endsAt) <= Date.now() ? "Expired" : "Upcoming"}
        </Status>}
        <div className="grid grid-cols-3 gap-2">{(["accent", "page", "text"] as const).map((token) => <label key={token} className="text-sm capitalize">
          {token} <input type="color" aria-label={token + " color"} className="ml-2 align-middle" value={/^#[0-9a-f]{6}$/i.test(theme[token]) ? theme[token] : "#000000"}
            onChange={(event) => setTheme({ ...theme, [token]: event.target.value })} />
          <input className={input} name={token} pattern="#[0-9A-Fa-f]{6}" placeholder="#000000" value={theme[token]}
            onChange={(event) => setTheme({ ...theme, [token]: event.target.value })} />
        </label>)}</div>
        <div className="rounded border border-border p-3" style={{ background: theme.page || "var(--page)", color: theme.text || "var(--text)" }}>
          <p className="font-medium" style={{ color: theme.accent || "var(--accent)" }}>Edition preview</p>
          <p>{entry?.draft.title ?? "Wisnip"}</p>

        </div>
      </>}
      {kind === "settings" && <>
        <Languages initial={(defaults.languages as string[] | undefined) ?? ["en"]}
          defaultLanguage={String(defaults.defaultLanguage ?? "en")} />
        <section className="space-y-2 border-t border-border pt-3">
          <h3 className="text-sm font-semibold">Visibility and release editions</h3>
          {flag("Platform visible", "visible")}{flag("Enable release editions", "editionsEnabled")}
        </section>
      </>}
      <button className={adminPrimary} name="intent" value="save">{busy ? "Saving…" : "Save draft"}</button>
    </fieldset>
    {entry && <div className="flex flex-wrap gap-2 border-t border-border pt-3">
      {entry.archived_at ? <button className={button} disabled={busy} formNoValidate name="intent" value="restore">Restore</button> : <>
        <button className={button} disabled={busy || dirty} formNoValidate name="intent" value="publish">{entry.published_id ? "Publish saved update" : "Publish saved draft"}</button>
        {entry.published_id && <button className={button} disabled={busy} formNoValidate name="intent" value="unpublish">Unpublish</button>}
        <button className={button} disabled={busy} formNoValidate name="intent" value="archive">{kind === "journey-item" ? "Remove association" : "Archive"}</button>
      </>}
    </div>}
  </Form>;
}

function ProductionSelect({ name, label, value, options, revisions }: {
  name: string; label: string; value?: ProductionLink; options: ProductionOption[]; revisions: RevisionOption[];
}) {
  const original = value ? `${value.productionId}|${value.revisionId ?? ""}` : "";
  const [selected, setSelected] = useState(original);
  const [query, setQuery] = useState("");
  const visible = options.filter((option) => option.title.toLowerCase().includes(query.toLowerCase()) || selected.startsWith(option.id + "|"));
  const [id, revision] = selected.split("|");
  return <div className="flex flex-wrap items-end gap-2">
    <label className="w-full text-sm">Find {label.toLowerCase()}
      <input type="search" className={input} value={query} onChange={(event) => setQuery(event.target.value)} />
    </label>
    <label className="min-w-0 flex-1 text-sm">{label}
      <select className={input} name={name} value={selected} onChange={(event) => setSelected(event.target.value)}>
        <option value="">None</option>
        {!!value && !options.some((option) => option.id === value.productionId) && <option value={original}>Archived production</option>}
        {visible.map((option) => <optgroup key={option.id} label={option.title}>
          <option value={option.id + "|"}>{option.title} · Studio draft</option>
          {revisions.filter((item) => item.production_id === option.id).map((item) =>
            <option key={item.id} value={`${option.id}|${item.id}`}>{option.title} · {item.label ?? `Version ${item.version}`}</option>)}
        </optgroup>)}
      </select>
    </label>
    {id && <Link className={button} target="_blank" rel="noopener" to={revision
      ? `/admin/catalogue-preview?production=${id}&revision=${revision}` : `/admin/studio?id=${id}`}>Preview</Link>}
    {id && <Link className={button} target="_blank" rel="noopener" to={`/admin/studio?id=${id}`}>Open Studio</Link>}
  </div>;
}

function Languages({ initial, defaultLanguage }: { initial: string[]; defaultLanguage: string }) {
  const labels: Record<string, string> = { en: "English", "hi-Latn": "Hindi in Roman script (Hinglish)" };
  const choices = [...new Set(["en", "hi-Latn", ...initial])];
  const [enabled, setEnabled] = useState(initial);
  const [primary, setPrimary] = useState(defaultLanguage);
  return <fieldset className="space-y-2 border-t border-border pt-3">
    <legend className="text-sm font-semibold">Languages</legend>
    {choices.map((code) => <label className="flex items-center gap-2 text-sm" key={code}>
      <input type="checkbox" name="languages" value={code} checked={enabled.includes(code)}
        onChange={(event) => {
          const next = event.target.checked ? [...enabled, code] : enabled.filter((item) => item !== code);
          setEnabled(next);
          if (!next.includes(primary)) setPrimary(next[0] ?? "");
        }} />{labels[code] ?? code}
    </label>)}
    <label className="block text-sm">Default language
      <select className={input} name="defaultLanguage" required value={primary} onChange={(event) => setPrimary(event.target.value)}>
        {!enabled.length && <option value="">Select a supported language</option>}
        {enabled.map((code) => <option key={code} value={code}>{labels[code] ?? code}</option>)}
      </select>
    </label>
    <p className="text-xs text-muted">Scientific terminology stays in English across localizations.</p>
  </fieldset>;
}


function SearchSelect({ label, name, options, initial, required }: {
  label: string; name: string; options: [string, string][]; initial: string; required?: boolean;
}) {
  const [selected, setSelected] = useState(initial);
  const [query, setQuery] = useState("");
  const visible = options.filter(([id, caption]) => id === selected || caption.toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="grid gap-2 sm:grid-cols-2">
    <label className="text-sm">Find {label.toLowerCase()}
      <input type="search" className={input} value={query} onChange={(event) => setQuery(event.target.value)} />
    </label>
    <label className="text-sm">{label}
      <select className={input} name={name} required={required} value={selected} onChange={(event) => setSelected(event.target.value)}>
        <option value="">{required ? "Choose" : "None"}</option>
        {selected && !options.some(([id]) => id === selected) && <option value={selected}>Unavailable selection</option>}
        {visible.map(([id, caption]) => <option key={id} value={id}>{caption}</option>)}
      </select>
    </label>
  </div>;
}
