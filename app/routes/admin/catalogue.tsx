import { validatedMutationOrigin } from "../../lib/request-origin.server";
import { paletteKeys } from "../../public/theme";
import { CatalogueListing } from "../../components/admin/catalogue-listing";
import { ManagementDialog, SearchCombobox } from "../../components/admin/management-interactions";
import { AvatarEditor, ArtworkEditor } from "../../components/admin/catalogue-media";
import { LibraryRelatedFields } from "../../components/admin/library-content";
import { adminButton, adminInput, adminPage, adminPrimary, adminSurface, PageHeading, Status } from "../../components/admin/management-ui";
import { artworkUrl, slugify } from "../../catalogue/artwork";
import { data, Form, Link, redirect, useBlocker, useLocation, useNavigate, useNavigation, useSubmit } from "react-router";
import { useEffect, useState, type ReactNode } from "react";
import { z } from "zod";
import type { Route } from "./+types/catalogue";
import { requireAdmin } from "../../lib/admin.server";
import { drafts, editionActive, sections, type Draft, type Entry, type Kind, type ProductionLink, type Section } from "../../catalogue/model";
import { draftError, productionChoices, publishedProductionChoices, publicationManifest, readCatalogue, readForm, validateRelationships, validateArtwork, validateProductionChoices } from "../../catalogue/store.server";
import { supportsProductionField, type ProductionField, type ProductionOption as PublishedProduction } from "../../catalogue/production-options";

function sectionOf(section: string | undefined): Section {
  if (!section || !Object.hasOwn(sections, section)) throw new Response("Catalogue page not found", { status: 404 });
  return section as Section;
}

export function shouldRevalidate({ currentUrl, nextUrl, formMethod, defaultShouldRevalidate }: {
  currentUrl: URL; nextUrl: URL; formMethod?: string; defaultShouldRevalidate: boolean;
}) {
  if (!formMethod && currentUrl.pathname === nextUrl.pathname && currentUrl.search !== nextUrl.search &&
    ["id", "item"].every((key) => currentUrl.searchParams.get(key) === nextUrl.searchParams.get(key))) return false;
  return defaultShouldRevalidate;
}

export async function loader({ request, params, context }: Route.LoaderArgs) {
  const { supabase, headers } = await requireAdmin(request, context);
  const section = sectionOf(params.section);
  const url = new URL(request.url);
  try {
    const editId = url.searchParams.get("item") ?? url.searchParams.get("id");
    const entriesRequest = readCatalogue(supabase, section);
    const editRequest = entriesRequest.then(entries =>
      entries.find(entry => editId ? entry.id === editId : section === "settings" && entry.kind === "settings"));
    const [entries, choices, publishedChoices, published] = await Promise.all([
      entriesRequest,
      editId && section === "editions" ? productionChoices(supabase) : { productions: [], revisions: [] },
      editId && (section === "flow" || section === "journeys" || section === "library") ? publishedProductionChoices(supabase) : [],
      editRequest.then(edit => edit?.published_id ? supabase.from("catalogue_publications").select("draft_version")
        .eq("id", edit.published_id).eq("entry_id", edit.id).maybeSingle() : null),
    ]);
    if (published?.error) throw new Error(published.error.message);
    const publishedVersion = published?.data?.draft_version as number | undefined;
    return data({ section, entries, ...choices, publishedChoices, publishedVersion, id: url.searchParams.get("id"), item: url.searchParams.get("item"),
      error: null }, { headers });
  } catch (error) {
    return data({ section, entries: [], productions: [], revisions: [], publishedChoices: [], id: null, item: null,
      publishedVersion: undefined, error: draftError(error) }, { headers, status: 503 });
  }
}

export async function action({ request, params }: Route.ActionArgs) {
  const { supabase, headers } = await requireAdmin(request);
  const section = sectionOf(params.section);
  if (!validatedMutationOrigin(request))
    return data({ error: "Invalid request origin." }, { status: 403, headers });
  try {
    const form = await request.formData();
    const intent = z.enum(["save", "publish", "unpublish", "archive", "restore", "restore-publication", "reorder"]).parse(form.get("intent") ?? "save");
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
    } else if (intent === "restore-publication" && current?.kind === "edition" && !current.archived_at) {
      const previous = await supabase.from("catalogue_publications").select("id,snapshot")
        .eq("entry_id", current.id).order("created_at", { ascending: false }).limit(2);
      if (previous.error) throw previous.error;
      const selected = previous.data.find(row => row.id !== current.published_id);
      if (!selected) throw new Error("There is no previous Edition publication.");
      const draft = drafts.edition.parse(selected.snapshot.metadata);
      const { data: row, error } = await supabase.from("catalogue_entries")
        .update({ draft, version: current.version + 1, updated_at: new Date().toISOString() })
        .eq("id", current.id).eq("version", current.version).select("id").maybeSingle();
      if (error || !row) throw new Error(error?.message ?? "The Edition changed. Reload before retrying.");
    } else if (intent === "publish" && current) {
      const previous = current.published_id && kind !== "edition" ? await supabase.from("catalogue_publications")
        .select("metadata:snapshot->metadata").eq("entry_id", current.id).eq("id", current.published_id).maybeSingle() : null;
      if (previous?.error) throw previous.error;
      await validateProductionChoices(supabase, current.draft, previous?.data?.metadata as Draft | undefined);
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
      await Promise.all([validateArtwork(supabase, next.draft), validateProductionChoices(supabase, next.draft, current?.draft)]);
      const saved = current
        ? await supabase.from("catalogue_entries")
          .update({ ...next, updated_at: new Date().toISOString(), version: current.version + 1 })
          .eq("id", current.id).eq("version", current.version).select("id").maybeSingle()
        : await supabase.from("catalogue_entries").insert({ ...next, kind }).select("id").single();
      if (saved.error || !saved.data)
        throw new Error(saved.error?.code === "23505" ? "That slug is already in use." : saved.error?.message ?? "The entry changed. Reload before retrying.");
      if (kind === "subject" || kind === "topic") return redirect(listingUrl(request, "save"), { headers });
      const query = new URLSearchParams(new URL(request.url).search);
      query.set("feedback", "save");
      query.set("id", kind === "journey-item" ? next.parent_id! : saved.data.id);
      if (kind === "journey-item") query.set("item", saved.data.id);
      return redirect(`/admin/${section}?${query}`, { headers });
    } else throw new Error("Save a draft before changing its publication status.");
    if (form.get("listing") === "1" || kind === "subject" || kind === "topic") return redirect(listingUrl(request, intent), { headers });
    const query = new URLSearchParams(new URL(request.url).search);
    query.set("feedback", intent);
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
function listingUrl(request: Request, feedback: string) {
  const url = new URL(request.url);
  url.searchParams.delete("id");
  url.searchParams.delete("item");
  url.searchParams.set("feedback", feedback);
  return url.pathname + url.search;
}
const status = (entry: Entry) => entry.archived_at ? "Archived" : entry.published_id ? "Published" : "Draft";

export default function Catalogue({ loaderData: state, actionData }: Route.ComponentProps) {
  const { section, entries, id, item } = state;
  const { kind, title } = sections[section];
  const settings = section === "settings";
  const selected = entries.find((entry) => entry.kind === kind && (settings || entry.id === id));
  const children = selected && kind === "journey"
    ? entries.filter((entry) => entry.kind === "journey-item" && entry.parent_id === selected.id) : [];
  const child = children.find((entry) => entry.id === item);
  const editingChild = !!selected && kind === "journey" && (item === "new" || !!child);
  const editing = editingChild ? child : selected;
  const editKind: Kind = editingChild ? "journey-item" : kind;
  const base = `/admin/${section}`;
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  params.delete("id");
  params.delete("item");
  const feedback = params.get("feedback");
  params.delete("feedback");
  const back = base + (params.size ? "?" + params : "");
  const create = new URLSearchParams(params);
  create.set("id", "new");
  const simple = kind === "subject" || kind === "topic";
  const navigation = useNavigation();
  const busy = navigation.state !== "idle";
  const pendingIntent = navigation.formData?.get("intent");
  const submit = useSubmit();
  const [dragged, setDragged] = useState<string | null>(null);
  const activeChildren = children.filter((row) => !row.archived_at);
  function move(entry: Entry, target?: Entry) {
    if (busy || !target || target.id === entry.id) return;
    submit({ intent: "reorder", kind: "journey-item", id: entry.id, version: String(entry.version),
      target: target.id }, { method: "post" });
  }
  const showEditor = settings || !!selected || id === "new";
  const label = kind === "library" ? "entry" : kind === "flow" ? "Flow" : kind === "edition" ? "release edition" : kind;
  const description = {
    subjects: "Organize the main areas of knowledge.", topics: "Organize concepts within subjects.",
    flow: "Pair short summaries with interactive explorations.", journeys: "Manage cinematic releases and their production lineup.",
    library: "Manage contextual explanations and scientific terminology.", editions: "Schedule artwork and theme changes for Journey releases.",
    settings: "Manage platform identity, languages and visibility.",
  }[section];
  const feedbackMessages = { save: "Draft saved.", publish: "Snapshot published.", unpublish: "Publication removed.",
    archive: "Entry archived.", restore: "Entry restored.", "restore-publication": "Previous publication restored as a draft.", reorder: "Production order saved." } as const;
  const [dismissedFeedback, setDismissedFeedback] = useState("");
  const message = feedback && Object.hasOwn(feedbackMessages, feedback) && dismissedFeedback !== location.key &&
    <div role="status" className="mb-4 flex items-center justify-between gap-2 rounded-lg bg-accent/10 px-4 py-2 text-sm">
      {feedbackMessages[feedback as keyof typeof feedbackMessages]}
      <button type="button" className="rounded px-2 py-1 hover:bg-soft" aria-label="Dismiss status" onClick={() => setDismissedFeedback(location.key)}>×</button>
    </div>;
  const error = (state.error || actionData?.error) && <p role="alert" className="my-3 rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm">{state.error || actionData?.error}</p>;
  const heading = settings ? title : editing?.draft.title ?? (editingChild ? "Attach production" : "New " + label);
  const editorKey = editing ? editing.id + ":" + editing.version : editKind;
  const props = {
    entry: editing, kind: editKind, entries, productionOptions: state.productions, revisionOptions: state.revisions, publishedChoices: state.publishedChoices,
    parent: editingChild ? selected?.id : undefined, busy, publishedVersion: state.publishedVersion,
    pendingIntent,
    newPosition: editingChild ? Math.max(-1, ...children.map((row) => row.position)) + 1 : 0,
  };
  const close = () => navigate(back, { replace: true });
  if (state.error) return <div className={adminPage}><PageHeading title={title} description={description} />{error}</div>;
  if (!showEditor || simple) return <div className="px-4 py-6 sm:px-8">
    <PageHeading title={title} description={description}
      actions={<Link className={adminPrimary} to={base + "?" + create}>New {label}</Link>} />
    {!showEditor && (error || message)}
    <CatalogueListing key={section} entries={entries} kind={kind} title={title} busy={busy} />
    {showEditor && <ManagementDialog title={heading} description={description} close={close}>
      <div className="px-5">{error}</div>
      <Editor key={editorKey} {...props} close={close} />
    </ManagementDialog>}
  </div>;
  const draft = selected?.draft;
  const banner = draft && "banner" in draft ? artworkUrl(draft.banner) : undefined;
  const poster = draft && "artwork" in draft ? artworkUrl(draft.artwork) : undefined;
  const associations = <>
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
  </>;
  return <div className={adminPage}>
    {!settings && <nav aria-label="Breadcrumb" className="mb-4 flex flex-wrap gap-2 text-sm text-muted">
      <Link className="hover:text-text" to={back}>{title}</Link><span aria-hidden>/</span>
      {editingChild && selected && <><Link className="hover:text-text" to={base + "?id=" + selected.id}>{selected.draft.title}</Link><span aria-hidden>/</span></>}
      <span aria-current="page">{heading}</span>
    </nav>}
    {kind === "journey" && !editingChild && selected ? <div className="relative isolate mb-5 flex min-h-44 items-end gap-4 overflow-hidden rounded-xl bg-soft p-5">
      {banner && <img src={banner} alt="" referrerPolicy="no-referrer" className="absolute inset-0 -z-20 size-full object-cover" />}
      {banner && <div className="absolute inset-0 -z-10 bg-black/65" />}
      {poster && <img src={poster} alt="" referrerPolicy="no-referrer" className="h-28 w-20 rounded-lg object-cover" />}
      <div className={banner ? "text-white" : ""}><h1 className="text-3xl font-semibold">{heading}</h1>
        <p className="mt-1 capitalize">{draft && "presentation" in draft && draft.presentation} · {activeChildren.length} productions</p></div>
    </div> : <PageHeading title={heading} description={description} />}
    {error || message}
    <Editor key={editorKey} {...props} associations={selected && !editingChild ? associations : undefined} />
  </div>;
}
type ProductionOption = { id: string; title: string };
type RevisionOption = { id: string; production_id: string; label: string | null; version: number };

function Editor({ entry, kind, entries, productionOptions, revisionOptions, publishedChoices, parent, busy, pendingIntent, publishedVersion, newPosition, close, associations }: {
  entry?: Entry; kind: Kind; entries: Entry[]; productionOptions: ProductionOption[];
  revisionOptions: RevisionOption[]; publishedChoices: PublishedProduction[]; parent?: string; busy: boolean; publishedVersion?: number; newPosition: number;
  pendingIntent?: FormDataEntryValue | null;
  close?: () => void; associations?: ReactNode;
}) {
  const defaults = (entry?.draft ?? {}) as Draft & Record<string, unknown>;
  const panels = kind === "flow" ? ["Overview", "Productions", "Publication"]
    : kind === "journey" ? ["Overview", "Productions", "Release", "Publishing"]
    : kind === "edition" ? ["Overview", "Artwork", "Schedule and theme", "Publication"] : [];
  const [panel, setPanel] = useState("Overview");
  const submit = useSubmit();
  const edition = entry?.draft && "accent" in entry.draft ? entry.draft : undefined;
  const group = (name: string, children: ReactNode) => <section hidden={panels.length > 0 && panel !== name}
    data-editor-section={name} className="space-y-4">{children}</section>;
  const [dirty, setDirty] = useState(false);
  const [slug, setSlug] = useState(entry?.slug ?? "");
  const [customSlug, setCustomSlug] = useState(!!entry);
  const changed = () => setDirty(true);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    const changedPage = currentLocation.pathname + currentLocation.search !== nextLocation.pathname + nextLocation.search;
    return dirty && !busy && changedPage;
  });
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (window.confirm("Discard unsaved changes?")) blocker.proceed();
    else blocker.reset();
  }, [blocker]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const [theme] = useState({
    accent: String(defaults.accent ?? ""), page: String(defaults.page ?? ""), text: String(defaults.text ?? ""),
  });
  const live = (type: Kind) => entries.filter((item) => item.kind === type && !item.archived_at && item.id !== entry?.id);
  const taxonomy = ["flow", "journey"].includes(kind);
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
  const production = (label: string, name: ProductionField) => <ProductionSelect label={label} name={name}
    value={defaults[name] as ProductionLink | undefined} options={productionOptions} revisions={revisionOptions}
    published={publishedChoices} changed={changed} />;
  return <Form method="post" onChange={(e) => { if (!(e.target instanceof HTMLInputElement && e.target.type === "search")) changed(); }} className={(close ? "" : adminSurface) + " space-y-4 p-4 sm:p-5"}
    onInvalidCapture={(event) => {
      const target = event.target as HTMLElement;
      const section = target.closest<HTMLElement>("[data-editor-section]");
      if (section?.dataset.editorSection) setPanel(section.dataset.editorSection);
      const details = target.closest("details");
      if (details) details.open = true;
    }}
    onSubmit={(event) => {
      const intent = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value;
      const prompt = intent === "archive" ? (kind === "journey-item" ? "Delete this episode association? The production and its saved revisions will be kept." :
        "Delete this entry from active use? Linked entries are protected and the archive can be restored.")
        : intent === "unpublish" ? "Remove the current publication?" : null;
      if (prompt && !window.confirm(prompt)) event.preventDefault();
    }}>
    <input type="hidden" name="id" value={entry?.id ?? ""} />
    <input type="hidden" name="version" value={entry?.version ?? ""} />
    <input type="hidden" name="kind" value={kind} />
    {parent && <input type="hidden" name="parent" value={parent} />}
    <div className="flex items-center justify-between">
      {kind === "settings" && <h2 className="font-semibold">Platform identity</h2>}
      {dirty && <Status tone="warning">Unsaved changes</Status>}
      {entry && <span className="text-xs text-muted">{status(entry)} · Version {entry.version}</span>}
      {kind === "library" && entry?.published_id && <label className="text-xs text-muted">
        Published Library ID
        <input className={input} value={entry.id} readOnly onFocus={event => event.currentTarget.select()} />
        In visual code, add the ID to the production’s <code>properties.libraryEntryIds</code> and set
        <code> data-library-id</code> on the specific button that should open the entry.
      </label>}
    </div>
    {panels.length > 0 && <nav aria-label="Editor sections" className="flex flex-wrap gap-2 border-b border-border pb-3">
      {panels.map((name) => <button type="button" key={name} aria-pressed={panel === name}
        className={panel === name ? adminPrimary : button} onClick={() => setPanel(name)}>{name}</button>)}
    </nav>}
    <fieldset disabled={busy || !!entry?.archived_at} className="space-y-3">
      {group("Overview", <>
      {field(kind === "settings" ? "Platform name" : "Title", "title", { required: true, fallback: kind === "settings" ? "Wisnip" : "" })}
      {field(kind === "journey" ? "Synopsis" : "Description", "description", { multiline: true })}
      {kind !== "settings" && <details className="rounded-lg border border-border p-3"><summary className="cursor-pointer text-sm font-medium">Advanced fields</summary><div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="text-sm">Slug <input className={input} name="slug" required pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={100} value={slug} onChange={(event) => { setCustomSlug(true); setSlug(event.target.value); }} /></label>
        <label className="text-sm">Order <input className={input} name="position" type="number" min={0} defaultValue={entry?.position ?? newPosition} /></label>
      </div></details>}
      {(taxonomy || kind === "topic") && <SearchSelect label="Subject" name="subject"
        options={choices("subject")} initial={String(defaults.subject ?? "")} required={kind === "topic"} changed={changed} />}
      {taxonomy && <SearchSelect label="Topic" name="topic" options={choices("topic")} initial={String(defaults.topic ?? "")} changed={changed} />}
      {kind === "topic" && <SearchSelect label="Parent topic" name="parent" options={choices("topic")} initial={entry?.parent_id ?? ""} changed={changed} />}
      {(kind === "topic" || kind === "subject") && <>
        {flag("Visible", "visible")}<AvatarEditor initial={String(defaults.avatar ?? "")} changed={changed} />
      </>}
      </>)}
      {group(kind === "journey" ? "Overview" : "Artwork", <>
      {kind === "flow" && <input type="hidden" name="artwork" value={String(defaults.artwork ?? "")}/>}
      {["journey", "journey-item", "edition"].includes(kind) &&
        <ArtworkEditor label={kind === "journey" ? "Poster" : "Artwork"}
          name="artwork" ratio={kind === "journey" ? "2 / 3" : "16 / 9"}
          initial={String(defaults.artwork ?? "")} changed={changed} />}
      {kind === "journey" && <>
        <ArtworkEditor label="Banner" name="banner" ratio="3 / 1" initial={String(defaults.banner ?? "")} changed={changed} />
        {select("Presentation", "presentation", [["movie", "Movie"], ["collection", "Movie collection"], ["episodic", "Episodic"]], "movie", true)}
      </>}
      </>)}
      {kind === "flow" && group("Productions", <>{production("Summary production", "summary")}{production("Exploration production", "exploration")}</>)}
      {kind === "journey-item" && <>{production("Production", "production")}
        <div className="grid grid-cols-3 gap-2">
          {field("Season", "season", { type: "number" })}{field("Episode", "episode", { type: "number" })}{field("Movie", "movie", { type: "number" })}
        </div>
      </>}
      {(kind === "journey" || kind === "journey-item") && <>
        {group("Release", <>{production("Trailer", "trailer")}{field("Release date and time (IST)", "releaseAt", { type: "datetime-local" })}</>)}
      </>}
      {kind === "library" && <>
        {select("Entry type", "entryType", ["definition", "concept", "law", "formula", "term"].map((value) => [value, value]), "definition", true)}
        <label className="block text-sm">Search definition
          <textarea name="definition" className={input} rows={3} maxLength={40_000} defaultValue={String(defaults.definition ?? "")} />
        </label>
        <label className="block text-sm">Aliases (one per line)
          <textarea name="aliases" className={input} rows={3} defaultValue={(defaults.aliases as string[] | undefined)?.join("\n")} />
        </label>
        {production("Library body", "libraryProduction")}
        <button type="button" className={button} disabled={!entry || dirty} onClick={() =>
          submit({ intent: "create-library-body", title: String(defaults.title ?? "") },
            { method: "post", action: "/admin/productions" })}>
          Create interactive production in Studio
        </button>
        <p className="text-sm text-muted">Save entry metadata before leaving. Publish a saved revision in Studio, then select it here and publish the Library entry.</p>
        <LibraryRelatedFields draft={entry?.draft && "libraryProduction" in entry.draft ? entry.draft : undefined}
          choices={choices("library")} changed={changed} />
        {entry && <p className="break-all text-xs text-muted">Stable library reference · {entry.id}</p>}
      </>}
      {kind === "edition" && group("Schedule and theme", <>
        <SearchSelect label="Journey" name="journey" options={choices("journey")} initial={String(defaults.journey ?? "")} required changed={changed} />
        {field("Activation time (IST)", "startsAt", { type: "datetime-local" })}
        {field("Expiration time (IST)", "endsAt", { type: "datetime-local" })}
        {flag("Enable edition", "active", false)}
        {entry && "startsAt" in entry.draft && <Status tone={editionActive(entry.draft, Date.now()) ? "positive" : "neutral"}>
          {editionActive(entry.draft, Date.now()) ? "Active schedule" : !entry.draft.active ? "Disabled"
            : entry.draft.endsAt && Date.parse(entry.draft.endsAt) <= Date.now() ? "Expired" : "Upcoming"}
        </Status>}
        {production("Homepage environment production", "environment")}
        <div className="grid gap-4 sm:grid-cols-2">{(["light", "dark"] as const).map(mode =>
          <fieldset key={mode} className="grid gap-2 rounded-lg border border-border p-3">
            <legend className="capitalize">{mode} palette</legend>
            {paletteKeys.map(key => <label key={key} className="grid grid-cols-2 items-center text-sm capitalize">
              {key}<input className={input} name={mode + "-" + key} pattern="#[0-9A-Fa-f]{6}" placeholder="Platform default"
                defaultValue={edition?.theme?.[mode][key] ?? (key === "primary" ? theme.accent : key === "page" ? theme.page : key === "text" ? theme.text : "")}/>
            </label>)}
          </fieldset>)}</div>
        <input type="hidden" name="accent" value={theme.accent}/><input type="hidden" name="page" value={theme.page}/>
        <input type="hidden" name="text" value={theme.text}/>
        <div className="grid gap-4 sm:grid-cols-2">
          {(["heading", "bodyFont"] as const).map(key => <label key={key} className="text-sm">
            {key === "heading" ? "Heading typeface" : "Body typeface"}
            <select className={input} name={key} defaultValue={edition?.theme?.[key === "heading" ? "heading" : "body"] ?? "system"}>
              <option value="system">System sans-serif</option><option value="serif">Georgia</option><option value="mono">Monospace</option>
            </select>
          </label>)}
        </div>
        {entry && <Link className={button} to={"/admin/edition-preview?id=" + entry.id} target="_blank">Preview saved draft</Link>}
      </>)}
      {kind === "settings" && <>
        <Languages initial={(defaults.languages as string[] | undefined) ?? ["en"]}
          defaultLanguage={String(defaults.defaultLanguage ?? "en")} />
        <section className="space-y-2 border-t border-border pt-3">
          <h3 className="text-sm font-semibold">Visibility and release editions</h3>
          {flag("Platform visible", "visible")}{flag("Enable release editions", "editionsEnabled")}
        </section>
      </>}
    </fieldset>
    {panels.length > 0 && group(kind === "journey" ? "Publishing" : "Publication", <div className="rounded-lg bg-soft p-4 text-sm">
      <h2 className="font-semibold">Publication</h2>
      <p className="mt-1 text-muted">{entry?.published_id
        ? "Published draft version " + (publishedVersion ?? "available") + ". Save changes before publishing a new snapshot."
        : "Save a draft before publishing. Later draft edits are independent of the published snapshot."}</p>
    </div>)}
    {associations && <div hidden={panel !== "Productions"}>{associations}</div>}
    <div className="sticky bottom-0 z-10 -mx-4 -mb-4 flex flex-wrap items-center gap-2 border-t border-border bg-surface px-4 py-3 sm:-mx-5 sm:-mb-5 sm:px-5">
      {close && <button type="button" className={button} onClick={close}>Cancel</button>}
      {!entry?.archived_at && <button className={adminPrimary} disabled={busy} name="intent" value="save">{pendingIntent === "save" ? "Saving draft…" : "Save draft"}</button>}
      {entry && kind === "edition" && !entry.archived_at && <button className={button} disabled={busy || dirty} formNoValidate name="intent" value="restore-publication">Restore previous publication as draft</button>}
      {entry && (entry.archived_at ? <button className={button} disabled={busy} formNoValidate name="intent" value="restore">Restore</button> : <>
        <button className={button} disabled={busy || dirty} formNoValidate name="intent" value="publish">{pendingIntent === "publish" ? "Publishing…" : entry.published_id ? "Publish update" : "Publish"}</button>
        {entry.published_id && <button className={button} disabled={busy} formNoValidate name="intent" value="unpublish">Unpublish</button>}
        <button className={button + " ml-auto"} disabled={busy || dirty} formNoValidate name="intent" value="archive">{pendingIntent === "archive" ? "Deleting…" : kind === "journey-item" ? "Delete association…" : "Delete…"}</button>
      </>)}
    </div>
  </Form>;
}

function ProductionSelect({ name, label, value, options, revisions, published, changed }: {
  name: ProductionField; label: string; value?: ProductionLink; options: ProductionOption[]; revisions: RevisionOption[];
  published: PublishedProduction[]; changed: () => void;
}) {
  const original = value ? `${value.productionId}|${value.revisionId ?? ""}` : "";
  const [selected, setSelected] = useState(original);
  const [id, revision] = selected.split("|");
  const presentation = name === "libraryProduction" ? "&presentation=library" : name === "exploration" ? "&presentation=exploration" : "";
  const choices: [string, string][] = name === "environment" ? options.flatMap((option) => [
    [option.id + "|", option.title + " · Studio draft"],
    ...revisions.filter((item) => item.production_id === option.id).map((item): [string, string] =>
      [option.id + "|" + item.id, option.title + " · " + (item.label ?? "Version " + item.version)]),
  ]) : published.filter(option => supportsProductionField(name, option.mode)).map(option => [
    option.id + "|" + option.revision_id,
    option.title + " · " + option.mode + " · " + (option.label || "Version " + option.version),
  ]);
  const previous = published.find(option => option.id === id);
  if (original && selected === original && !choices.some(([key]) => key === original))
    choices.push([original, (previous?.title ? previous.title + " · " : "") + (revision ? "Previously linked revision" : "Studio draft")]);
  return <div className="grid gap-2 rounded-lg border border-border p-3 sm:grid-cols-[1fr_auto_auto] sm:items-end">
    <SearchCombobox label={label} name={name} value={selected} options={choices}
      onSelect={(value) => { setSelected(value); changed(); }} />
    {id && (revision || name !== "libraryProduction") && <Link className={button} target="_blank" rel="noopener" to={revision
      ? `/admin/catalogue-preview?production=${id}&revision=${revision}${presentation}` : `/admin/studio?id=${id}${presentation}`}>Preview</Link>}
    {id && <Link className={button} target="_blank" rel="noopener" to={`/admin/studio?id=${id}${presentation}`}>Open Studio</Link>}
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


function SearchSelect({ label, name, options, initial, required, changed }: {
  label: string; name: string; options: [string, string][]; initial: string; required?: boolean; changed: () => void;
}) {
  const [value, setValue] = useState(initial);
  return <SearchCombobox label={label} name={name} options={options} value={value} required={required}
    onSelect={(next) => { setValue(next); changed(); }} />;
}
