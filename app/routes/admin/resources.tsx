import { validatedMutationOrigin } from "../../lib/request-origin.server";
import { SearchCombobox } from "../../components/admin/management-interactions";
import { adminButton, adminPrimary, EmptyState } from "../../components/admin/management-ui";
import { ResourceRegistry } from "../../resources/registry";
import { MediaUpload } from "../../components/admin/media-upload";
import { MEDIA_BUCKET } from "../../resources/media.server";
import { ResourceComponents } from "../../components/admin/resource-components";
import { createComponent } from "../../resources/authoring";
import { duplicateResource } from "../../resources/create";
import { Form, data, useBlocker, useNavigate, useNavigation, useSubmit, type ShouldRevalidateFunctionArgs } from "react-router";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { fetchLibraryRevision, loadLibrary, type LibraryRevision } from "../../studio/resource-library";
import { listLibraryRevisions } from "../../resources/admin-library.server";
import { AdminPlaceholder } from "../../components/admin/admin-loading";
import type { Route } from "./+types/resources";
import { saveResource } from "../../resources/service.server";
import { requireAdmin } from "../../lib/admin.server";
import { createResource, createResourceRevision } from "../../resources/create";
import { parseResource, validateResource } from "../../resources/validation";
import { RESOURCE_KINDS, type Resource } from "../../resources/types";
const ResourcePreview = lazy(() => import("../../components/admin/resource-preview")
  .then(module => ({ default: module.ResourcePreview })));
// Character and animation documents open in the character workspace (loaded only for them).
const CharacterWorkspace = lazy(() => import("../../components/admin/character-workspace"));
const isCharacterDocument = (resource: Resource | null) => resource?.source.type === "data" &&
  ["wisnip-character", "wisnip-animation"].includes(String((resource.source.data as { format?: unknown }).format));

// Opening a resource records it in the URL (?resource=&revision=) for links and the assistant's page
// context. That alone must not reload the library.
export function shouldRevalidate({ currentUrl, nextUrl, formMethod, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs) {
  if (formMethod || currentUrl.pathname !== nextUrl.pathname) return defaultShouldRevalidate;
  const strip = (url: URL) => { const params = new URLSearchParams(url.search); params.delete("resource"); params.delete("revision"); return params.toString(); };
  return strip(currentUrl) !== strip(nextUrl) && defaultShouldRevalidate;
}
export async function loader({ request, context }: Route.LoaderArgs) {
  const { supabase, headers } = await requireAdmin(request, context);
  const revisions = (await listLibraryRevisions(supabase, null, request.signal))
    .map(({ id, revisionId, name, kind, archived }) => ({ id, revisionId, name, kind, archived }));
  const params = new URL(request.url).searchParams;
  return data({ revisions, selectedResource: params.get("resource"), selectedRevision: params.get("revision"),
    archivedIds: [...new Set(revisions.filter(row => row.archived).map(row => row.id))] }, { headers });
}
export async function action({ request }: Route.ActionArgs) {
  const { supabase, headers } = await requireAdmin(request);
  if (!validatedMutationOrigin(request))
    throw new Response("Invalid origin", { status: 403, headers });
  try {
    const f = await request.formData();
    const intent = f.get("intent");
    if (intent === "archive" || intent === "restore") {
      const id = String(f.get("resourceId") ?? "");
      if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error("Select a saved resource.");
      const { data: updated, error } = await supabase.from("resources")
        .update({ archived_at: intent === "archive" ? new Date().toISOString() : null })
        .eq("id", id).select("id").maybeSingle();
      if (error || !updated) throw new Error(error?.message ?? "Unable to update resource archive status.");
      return data({ saved: null, error: null }, { headers });
    }
    const parsed = parseResource(String(f.get("document") ?? ""));
    if (!parsed.success)
      throw new Error(
        parsed.issues.map((i) => `${i.path}: ${i.message}`).join("\n"),
      );
    const original = parsed.resource;
    if (intent !== "create" && intent !== "revise")
      throw new Error("Invalid operation");
    if (intent === "revise") {
      const { data: base, error } = await supabase
        .from("resource_revisions")
        .select("document")
        .eq("id", String(f.get("base")))
        .eq("resource_id", original.id)
        .single();
      if (error || !base || original.revisionId !== String(f.get("base")))
        throw new Error("Resource identity cannot change");
    }
    if (original.source.type === "asset") {
      const { bucket, path, checksum, byteSize } = original.source;
      const object = await supabase.storage.from(bucket).info(path);
      if (object.error || !object.data || object.data.size !== byteSize)
        throw new Error("The referenced asset is inaccessible or its saved size does not match.");
      if (bucket === MEDIA_BUCKET && (!checksum || !path.startsWith(checksum + ".")))
        throw new Error("Use an uploaded asset with a matching content checksum.");
    }
    const r =
      intent === "create"
        ? {
            ...original,
            id: crypto.randomUUID(),
            revisionId: crypto.randomUUID(),
            createdAt: new Date().toISOString(),
          }
        : createResourceRevision(original);
    if (r.dependencies.length) {
      const registry = new ResourceRegistry(async ({ resourceId, revisionId }) => {
        if (resourceId === r.id && revisionId === r.revisionId) return r;
        const { data, error } = await supabase.from("resource_revisions").select("document")
          .eq("resource_id", resourceId).eq("id", revisionId).maybeSingle();
        if (error || !data) throw new Error(`Missing dependency ${resourceId}, revision ${revisionId}.`);
        return data.document;
      });
      try { await registry.resolve({ resourceId: r.id, revisionId: r.revisionId }); }
      finally { registry.dispose(); }
    }
    const stored = await saveResource(supabase, r, intent === "create");
    // An unchanged resource keeps its latest revision rather than duplicating it.
    return data({ saved: stored.deduplicated ? { ...r, revisionId: stored.revisionId, createdAt: original.createdAt } : r,
      error: null, unchanged: stored.deduplicated }, { headers });
  } catch (e) {
    return data(
      { saved: null, error: e instanceof Error ? e.message : String(e) },
      { status: 400, headers },
    );
  }
}
const btn = adminButton;
export default function Resources({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  const [search, setSearch] = useState("");
  const [archived, setArchived] = useState(false);
  const [kind, setKind] = useState<Resource["kind"] | "">("");
  const [draft, setDraft] = useState("");
  const [savedText, setSavedText] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [undo, setUndo] = useState<string[]>([]);
  const [redo, setRedo] = useState<string[]>([]);
  const [editError, setEditError] = useState("");
  const [scope, setScope] = useState("json");
  const [scopedDraft, setScopedDraft] = useState<string | null>(null);
  const [componentPending, setComponentPending] = useState(false);
  const submit = useSubmit();
  const navigate = useNavigate();
  function syncUrl(resource: { id: string; revisionId: string } | null) {
    const params = new URLSearchParams(window.location.search);
    if (resource) { params.set("resource", resource.id); params.set("revision", resource.revisionId); }
    else { params.delete("resource"); params.delete("revision"); }
    const search = params.toString() ? "?" + params : "";
    if (search !== window.location.search) navigate({ search }, { replace: true, preventScrollReset: true });
  }
  function clearEditing() {
    readController.current?.abort();
    setReading(false);
    setUndo([]);
    setRedo([]);
    setSelected(null);
    setEditError("");
    setScope("json");
    setScopedDraft(null);
    setComponentPending(false);
  }
  function apply(resource: unknown) {
    const result = validateResource(resource);
    if (!result.success) {
      setEditError(result.issues.map((issue) => `${issue.path}: ${issue.message}`).join("\n"));
      return false;
    }
    const next = JSON.stringify(result.resource, null, 2);
    if (next !== draft) {
      setUndo((past) => [...past.slice(-49), draft]);
      setRedo([]);
      setDraft(next);
    }
    setEditError("");
    return true;
  }
  const [base, setBase] = useState("");
  const [identity, setIdentity] = useState("");
  const [limit, setLimit] = useState(30);
  const [reading, setReading] = useState(false);
  const readController = useRef<AbortController>(undefined);
  useEffect(() => () => readController.current?.abort(), []);
  useEffect(() => setLimit(30), [kind, archived, search]);
  const busy = useNavigation().state !== "idle";
  function open(r: Resource) {
    clearEditing();
    setBase(r.revisionId);
    setIdentity(r.id);
    const text = JSON.stringify(r, null, 2);
    setSavedText(text);
    setDraft(text);
    if (isCharacterDocument(r) || window.innerWidth < 640) setLibrary(false);
    syncUrl(r);
  }
  async function openRevision(r: { id: string; revisionId: string }) {
    if (!canReplaceDraft()) return;
    readController.current?.abort();
    const controller = new AbortController();
    readController.current = controller;
    setReading(true);
    setEditError("");
    try {
      const resource = await fetchLibraryRevision(r.id, r.revisionId, controller.signal);
      if (!controller.signal.aborted) open(resource);
    } catch (error) {
      if (!controller.signal.aborted) setEditError(String(error));
    } finally {
      if (!controller.signal.aborted) setReading(false);
    }
  }
  function fresh(template?: Resource) {
    if (!canReplaceDraft()) return;
    clearEditing();
    syncUrl(null);
    if (template || window.innerWidth < 640) setLibrary(false);
    if (template) {
      setBase(""); setIdentity(""); setSavedText(""); setKind(template.kind); setMode("Visual");
      setDraft(JSON.stringify(template, null, 2));
      return;
    }
    setBase("");
    setIdentity("");
    setSavedText("");
    setDraft(
      JSON.stringify(
        createResource("Untitled resource", kind || "object", { type: "data", data: {} }),
        null,
        2,
      ),
    );
  }
  const parsed = useMemo(() => parseResource(draft), [draft]);
  const savedResource = useMemo(() => {
    const saved = parseResource(savedText);
    return saved.success ? [saved.resource] : [];
  }, [savedText]);
  const visibleResources = useMemo(() => loaderData.revisions.filter(r => (!kind || r.kind === kind) &&
    r.archived === archived && (r.name + " " + r.kind).toLowerCase().includes(search.toLowerCase())),
  [loaderData.revisions, kind, archived, search]);
  const valid =
    parsed.success &&
    (!base ||
      (parsed.resource.id === identity && parsed.resource.revisionId === base));
  const [mode, setMode] = useState<"Code" | "Split" | "Visual">("Split");
  const [library, setLibrary] = useState(true);
  const [history, setHistory] = useState(false);
  const [revisionHistory, setRevisionHistory] = useState<{ id: string; items: LibraryRevision[] }>();
  useEffect(() => {
    if (!history || !identity) return;
    const controller = new AbortController();
    loadLibrary(controller.signal, identity).then(items => {
      if (!controller.signal.aborted) setRevisionHistory({ id: identity, items });
    }).catch(error => { if (!controller.signal.aborted) setEditError(String(error)); });
    return () => controller.abort();
  }, [history, identity, loaderData.revisions]);
  const [components, setComponents] = useState(true);
  const [componentWidth, setComponentWidth] = useState(245);
  const resource = parsed.success ? parsed.resource : null;
  const scopeText = !resource ? "" : scope === "source"
    ? resource.source.type === "code" ? resource.source.code.source : ""
    : scope === "data" ? resource.source.type === "data" ? JSON.stringify(resource.source.data, null, 2) : ""
    : JSON.stringify(resource[scope as "parameters" | "metadata" | "dependencies"], null, 2);
  function applyScope() {
    if (scopedDraft === null) return;
    try {
      const next = scope === "json" ? JSON.parse(scopedDraft) : structuredClone(resource);
      if (!next) throw new Error("Open a valid resource before editing a scope.");
      if (base && (next.id !== identity || next.revisionId !== base))
        throw new Error("Resource and revision identities cannot change.");
      if (scope === "source") next.source.code.source = scopedDraft;
      else if (scope === "data") next.source.data = JSON.parse(scopedDraft);
      else if (scope !== "json") next[scope] = JSON.parse(scopedDraft);
      if (apply(next)) setScopedDraft(null);
    } catch (error) {
      setEditError(error instanceof Error ? error.message : String(error));
    }
  }
  const dirty = draft !== savedText || scopedDraft !== null || componentPending;
  function canReplaceDraft() {
    return !dirty || window.confirm("Discard unsaved resource edits?");
  }
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (window.confirm("Discard unsaved resource edits and leave the workspace?")) blocker.proceed();
    else blocker.reset();
  }, [blocker]);
  const [ratio, setRatio] = useState(45);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  useEffect(() => {
    const selected = loaderData.revisions.find((revision) => revision.id === loaderData.selectedResource);
    if (selected) void openRevision({ id: selected.id, revisionId: loaderData.selectedRevision && /^[a-f0-9-]{36}$/i.test(loaderData.selectedRevision)
      ? loaderData.selectedRevision : selected.revisionId });
  }, [loaderData.selectedResource]);
  useEffect(() => {
    if (actionData?.saved) open(actionData.saved);
  }, [actionData]);
  return (
    <main className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden p-3 gap-3">
      <Form
        method="post"
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-3"
        onSubmit={(e) => {
          if (!valid || scopedDraft !== null || componentPending) e.preventDefault();
        }}
      >
        <input type="hidden" name="resourceId" value={identity} />
        <input type="hidden" name="base" value={base} />
        <input type="hidden" name="document" value={draft} />
        <header className="flex max-h-[22dvh] shrink-0 flex-wrap items-center gap-2 overflow-auto border-b border-border pb-3">
          <button
            type="button"
            className={btn}
            onClick={() => setLibrary(!library)}
          >
            Library
          </button>
          <div className="mr-auto min-w-0">
            <h1 className="font-semibold">
              {parsed.success ? parsed.resource.name : "Resources"}
            </h1>
            <p className="text-xs text-muted">Resource workspace</p>
          </div>
          {(["Code", "Split", "Visual"] as const).map((m) => (
            <button
              type="button"
              key={m}
              className={btn + (mode === m ? " bg-soft ring-1 ring-accent" : "")}
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
            >
              {m}
            </button>
          ))}
          <button
            type="button"
            className={btn}
            onClick={() => setHistory(!history)}
          >
            Revisions
          </button>
          <button
            type="button"
            className={btn}
            onClick={() => {
              if (savedResource[0]) open(savedResource[0]);
              else { clearEditing(); setDraft(""); }
            }}
          >
            Discard
          </button>
          {resource?.authoring && <button type="button" className={btn}
            disabled={componentPending} onClick={() => setComponents(!components)}>Components</button>}
          {resource?.source.type === "data" && resource.target !== "audio" && !resource.authoring &&
            Object.keys(resource.source.data).length === 0 && <button type="button" className={btn}
              disabled={scopedDraft !== null || componentPending} onClick={() => {
                const group = createComponent("group", null);
                const mesh = createComponent("mesh", group.id);
                if (apply({ ...resource, authoring: { version: 1, components: [group, mesh] } })) setSelected(mesh.id);
              }}>Enable component authoring</button>}
          <button type="button" className={btn} disabled={!undo.length || scopedDraft !== null || componentPending} onClick={() => {
            setRedo((future) => [draft, ...future]);
            setDraft(undo.at(-1)!);
            setUndo(undo.slice(0, -1));
          }}>Undo</button>
          <button type="button" className={btn} disabled={!redo.length || scopedDraft !== null || componentPending} onClick={() => {
            setUndo((past) => [...past, draft]);
            setDraft(redo[0]);
            setRedo(redo.slice(1));
          }}>Redo</button>
          {resource && <button type="button" className={btn} disabled={scopedDraft !== null || componentPending} onClick={() => {
            const copied = duplicateResource(resource);
            setSavedText("");
            clearEditing();
            setBase("");
            setIdentity("");
            syncUrl(null);
            setDraft(JSON.stringify(copied, null, 2));
          }}>Duplicate resource</button>}
          {identity && <button type="button" className={btn} disabled={busy || scopedDraft !== null || componentPending} onClick={() => {
            const isArchived = loaderData.archivedIds.includes(identity);
            if (isArchived || window.confirm("Delete this resource from active use? Referenced resources are protected and stored files are retained.")) {
              submit({ intent: isArchived ? "restore" : "archive", resourceId: identity }, { method: "post" });
            }
          }}>
            {loaderData.archivedIds.includes(identity) ? "Restore resource" : "Delete resource…"}
          </button>}
          <button
            name="intent" value={base ? "revise" : "create"}
            className={adminPrimary}
            disabled={!valid || busy || scopedDraft !== null || componentPending || loaderData.archivedIds.includes(identity)}
          >
            {busy ? "Saving…" : base ? "Save revision" : "Create resource"}
          </button>
        </header>
        {reading && <p role="status" className="text-sm text-muted">Opening resource revision…</p>}
        {editError && <p role="alert" className="max-h-20 overflow-auto whitespace-pre-wrap text-sm text-red-500">{editError}</p>}
        {actionData?.error && (
          <p role="alert" className="text-sm text-red-500">
            {actionData.error}
          </p>
        )}
        {history && (
          <div className="max-h-32 shrink-0 overflow-auto rounded border border-border p-2">
            {identity && revisionHistory?.id !== identity && <AdminPlaceholder variant="editor" label="Loading revision history" />}
            {identity && revisionHistory?.id === identity && revisionHistory.items.map((r) => (
                <button
                  type="button"
                  key={r.revisionId}
                  className="block text-xs p-2 hover:bg-soft"
                  disabled={scopedDraft !== null || componentPending}
                  onClick={() => { void openRevision(r); }}
                >
                  {new Date(r.createdAt).toLocaleString()} · {r.revisionId}
                </button>
              ))}
          </div>
        )}
        <div className="flex flex-1 min-h-0 min-w-0 gap-2 overflow-hidden">
          {library && (
            <aside className="flex w-full sm:w-[clamp(11rem,20vw,16rem)] shrink-0 flex-col gap-3 overflow-auto rounded-xl border border-border bg-surface p-3">
              <h2 className="font-semibold">Resource library</h2>
              <input
                className="w-full rounded border border-border bg-page p-2 text-sm"
                placeholder="Search resources" aria-label="Search resources" type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <SearchCombobox label="Category" value={kind} empty="All categories"
                options={RESOURCE_KINDS.map((item) => [item, item])}
                onSelect={(value) => setKind(value as Resource["kind"])} />
              <button type="button" className={btn} disabled={scopedDraft !== null || componentPending} onClick={() => fresh()}>
                + New resource
              </button>
              <button type="button" className={btn} disabled={scopedDraft !== null || componentPending} onClick={() => {
                void import("../../character/definition").then(({ createCharacterDocument }) => {
                  const next = createResource("Untitled character", "character", { type: "data", data: createCharacterDocument() as never });
                  next.tags = ["character", "anime"];
                  next.parameters = [
                    { name: "hairColor", label: "Hair colour", description: "Overrides hair.color.", type: "color", defaultValue: "#3b2a4a", required: false, constraints: {} },
                    { name: "outfitColor", label: "Outfit colour", description: "Overrides outfit.top.color.", type: "color", defaultValue: "#f3f1ec", required: false, constraints: {} },
                    { name: "eyeColor", label: "Eye colour", description: "Overrides face.iris.", type: "color", defaultValue: "#3f7fd6", required: false, constraints: {} },
                  ] as never;
                  fresh(next);
                });
              }}>+ New character</button>
              <button type="button" className={btn} disabled={scopedDraft !== null || componentPending} onClick={() => {
                const next = createResource("Untitled animation", "animation", { type: "data", data: { format: "wisnip-animation", version: 1,
                  clip: { name: "untitled", duration: 2, loop: false, interpolation: "smooth", tracks: { spine: [[0, 0, 0, 0], [1, 6, 0, 0], [2, 0, 0, 0]] } } } as never });
                next.tags = ["character", "animation"];
                fresh(next);
              }}>+ New animation</button>
              <button
                type="button"
                className={btn}
                disabled={scopedDraft !== null || componentPending}
                onClick={() => {
                  if (!canReplaceDraft()) return;
                  clearEditing();
                  setSavedText("");
                  setBase("");
                  setIdentity("");
                  setDraft("");
                  syncUrl(null);
                  setMode("Split");
                }}
              >
                Import JSON
              </button>
              <label className="flex gap-2 text-xs"><input type="checkbox" checked={archived}
                onChange={(event) => setArchived(event.target.checked)} /> Show archived resources</label>
              <MediaUpload disabled={busy || dirty} onUploaded={(source, category, name) => {
                const assetKind = category === "video" ? "object" : category as Resource["kind"];
                const next = createResource(name, assetKind, source);
                clearEditing();
                setBase("");
                setIdentity("");
                setSavedText("");
                syncUrl(null);
                setKind(assetKind);
                setDraft(JSON.stringify(next, null, 2));
              }} />
              {visibleResources.slice(0, limit).map((r) => (
                  <button
                    type="button"
                    key={r.id}
                    className={
                      "rounded-lg border border-transparent px-3 py-2 text-left text-sm hover:bg-soft " +
                      (identity === r.id ? "bg-soft" : "")
                    }
                    disabled={scopedDraft !== null || componentPending}
                  onClick={() => { void openRevision(r); }}
                  >
                    {r.name}
                    <span className="block text-xs text-muted">{r.kind}</span>
                  </button>
                ))}
              {limit < visibleResources.length && <button type="button" className={btn} onClick={() => setLimit(limit + 30)}>Show more</button>}
            </aside>
          )}
          {components && resource?.authoring && (
            <aside className="shrink-0 overflow-auto rounded border border-border" style={{ width: componentWidth }}>
              <input type="range" min={180} max={380} className="mx-2" aria-label="Component panel width"
                value={componentWidth} onChange={(event) => setComponentWidth(Number(event.target.value))} />
              <ResourceComponents resource={resource} selected={selected} select={setSelected}
                apply={apply} locked={scopedDraft !== null || busy}
                pending={componentPending} onPending={setComponentPending} />
            </aside>
          )}
          <div
            className={(library ? "hidden sm:grid" : "grid") + " flex-1 min-w-0 min-h-0 gap-2" + (mode === "Split" ? " max-lg:!grid-cols-1 max-lg:grid-rows-2" : "")}
            style={{
              gridTemplateColumns:
                mode === "Split"
                  ? `minmax(0,${ratio}fr) minmax(0,${100 - ratio}fr)`
                  : "minmax(0,1fr)",
            }}
          >
            {mode !== "Visual" && (
              <section className="flex min-w-0 min-h-0 flex-col overflow-hidden rounded border border-border">
                <div className="flex shrink-0 flex-wrap items-center justify-between border-b border-border p-2 text-sm">
                  <select aria-label="Resource editor scope" className={btn} disabled={scopedDraft !== null || componentPending}
                    value={scope} onChange={(event) => setScope(event.target.value)}>
                    <option value="json">Resource JSON</option>
                    {resource?.source.type === "code" && <option value="source">Executable source</option>}
                    {resource?.source.type === "data" && <option value="data">Data document</option>}
                    {resource && <>
                      <option value="parameters">Parameters</option>
                      <option value="dependencies">Dependencies</option>
                      <option value="metadata">Metadata</option>
                    </>}
                  </select>
                  <div className="flex gap-1">
                    <button type="button" className={btn} disabled={scopedDraft === null || busy} onClick={applyScope}>Apply</button>
                    <button type="button" className={btn} disabled={scopedDraft === null} onClick={() => {
                      setScopedDraft(null);
                      setEditError("");
                    }}>Discard edits</button>
                  </div>
                </div>
                <textarea
                  value={scopedDraft ?? (scope === "json" ? draft : scopeText)}
                  onChange={(event) => setScopedDraft(event.target.value)}
                  placeholder="Paste resource JSON"
                  spellCheck={false}
                  wrap="off"
                  className="min-h-0 min-w-0 flex-1 resize-none overflow-auto bg-page p-3 font-mono text-xs outline-none"
                />
                {draft && !valid && (
                  <p className="max-h-24 overflow-auto border-t border-border p-2 text-xs text-red-500">
                    {parsed.success
                      ? "IDs cannot change"
                      : parsed.issues
                          .map((i) => `${i.path}: ${i.message}`)
                          .join("; ")}
                  </p>
                )}
              </section>
            )}
            <section
              className={
                "min-w-0 min-h-0 overflow-auto rounded border border-border " +
                (mode === "Code" ? "hidden" : "")
              }
            >
              {reading && !resource ? <AdminPlaceholder variant="preview" label="Loading resource preview" /> : valid && parsed.success && isCharacterDocument(parsed.resource) ? (
                <Suspense fallback={<AdminPlaceholder variant="preview" label="Loading character workspace" />}>
                  <CharacterWorkspace resource={parsed.resource} revisions={savedResource} apply={apply}
                    locked={scopedDraft !== null || componentPending || busy} />
                </Suspense>
              ) : valid && parsed.success ? (
                <Suspense fallback={<AdminPlaceholder variant="preview" label="Loading resource preview" />}><ResourcePreview
                  resource={parsed.resource}
                  revisions={savedResource}
                  selected={selected}
                  onModelOverride={scopedDraft === null && !componentPending && !busy && resource ? (id, patch) => {
                    const modelOverrides = { ...resource.modelOverrides };
                    if (patch) modelOverrides[id] = { ...modelOverrides[id], ...patch };
                    else delete modelOverrides[id];
                    apply({ ...resource, modelOverrides });
                  } : undefined}
                  onSelect={scopedDraft === null && !componentPending && !busy ? setSelected : undefined}
                  onTransform={scopedDraft === null && !componentPending && !busy && resource?.authoring ? (id, patch) => {
                    apply({ ...resource, authoring: { ...resource.authoring!, components: resource.authoring!.components.map(
                      (node) => node.id === id ? { ...node, ...patch } : node,
                    ) } });
                  } : undefined}
                /></Suspense>
              ) : (
                <EmptyState title="Resource preview">Create a resource or import valid resource JSON to preview it.</EmptyState>
              )}
            </section>
          </div>
        </div>
        {mode === "Split" && (
          <label className="flex shrink-0 items-center gap-3 text-xs text-muted">
            Editor width{" "}
            <input
              type="range"
              min={25}
              max={70}
              value={ratio}
              onChange={(e) => setRatio(+e.target.value)}
            />
          </label>
        )}
      </Form>
    </main>
  );
}
