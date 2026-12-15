import { useEffect, useState } from "react";
import type { JsonObject, ResourceReference } from "../production";
import { RESOURCE_KINDS } from "../resources";
import { loadLibrary, type LibraryRevision } from "./resource-library";
import { AdminPlaceholder } from "../components/admin/admin-loading";

const control = "rounded border border-border bg-page px-2 py-1";

export function ResourceLibrary({
  references, onInsert, onUpdate, onRemove,
}: {
  references: ResourceReference[];
  onInsert: (revision: LibraryRevision, placement: "reference" | "visual" | "audio") => void;
  onUpdate: (id: string, revision: LibraryRevision, parameters: JsonObject) => boolean;
  onRemove: (id: string) => void;
}) {
  const [catalog, setCatalog] = useState<LibraryRevision[]>();
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("");
  const [selected, setSelected] = useState("");
  const [selectedRevision, setSelectedRevision] = useState("");
  const [referenceId, setReferenceId] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    loadLibrary(controller.signal).then(setCatalog).catch((error) => {
      if (!controller.signal.aborted) setError(String(error));
    });
    return () => controller.abort();
  }, []);
  const filtered = catalog?.filter((revision) =>
    !revision.archived && (!kind || revision.kind === kind) &&
    revision.name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const latest = filtered?.find((entry) => entry.id === selected);
  const reference = references.find((entry) => entry.id === referenceId);
  const [selectedHistory, selectedHistoryError] = useRevisionHistory(latest?.id);
  const sameResource = !!reference && reference.resourceId === latest?.id;
  const [referenceHistory, referenceHistoryError] = useRevisionHistory(sameResource ? undefined : reference?.resourceId);
  const revision = selectedHistory?.find(entry => entry.revisionId === selectedRevision) ?? latest;
  const revisions = (sameResource ? selectedHistory : referenceHistory) ?? [];
  const current = revisions.find((entry) => entry.revisionId === reference?.revisionId);
  return (
    <div className="space-y-3 border-b border-border p-3 text-xs">
      {(error || selectedHistoryError || referenceHistoryError) && <p role="alert" className="text-red-500">{error || selectedHistoryError || referenceHistoryError}</p>}
      {!catalog && !error && <AdminPlaceholder variant="list" label="Loading saved resources" />}
      {catalog && <>
        <div className="flex flex-wrap gap-2">
          <input className={control} placeholder="Search resources" aria-label="Search resources"
            value={search} onChange={(e) => setSearch(e.target.value)} />
          <select className={control} aria-label="Resource category" value={kind}
            onChange={(e) => setKind(e.target.value)}>
            <option value="">All categories</option>
            {RESOURCE_KINDS.map((value) => <option key={value}>{value}</option>)}
          </select>
          <select className={control} aria-label="Saved resource" value={latest?.id ?? ""}
            onChange={(e) => { setSelected(e.target.value); setSelectedRevision(""); }}>
            <option value="">Choose a saved resource</option>
            {filtered?.map((entry) => (
              <option key={entry.id} value={entry.id}>{entry.name}</option>
            ))}
          </select>
          {latest && selectedHistory && <select className={control} aria-label="Saved resource revision"
            value={revision?.revisionId} onChange={event => setSelectedRevision(event.target.value)}>
            {selectedHistory.map(entry => <option key={entry.revisionId} value={entry.revisionId}>
              {entry.createdAt.slice(0, 10)} · {entry.revisionId.slice(0, 8)}
            </option>)}
          </select>}
          {revision && <>
            <button className={control} onClick={() => onInsert(revision, "reference")}>Add reference</button>
            {(revision.sourceType === "code" || (revision.kind === "character" && revision.sourceType === "data")) && revision.target !== "audio" &&
              <button className={control} onClick={() => onInsert(revision, "visual")}>Add visual</button>}
            {revision.mimeType?.startsWith("audio/") && revision.target !== "visual" &&
              <button className={control} onClick={() => onInsert(revision, "audio")}>Add audio</button>}
          </>}
        </div>
        {references.length > 0 && (
          <select className={control} aria-label="Production resource reference" value={reference?.id ?? ""}
            onChange={(e) => setReferenceId(e.target.value)}>
            <option value="">Inspect a production reference</option>
            {references.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {catalog.find((item) => item.id === entry.resourceId)?.name ?? "Production resource"} · {entry.id}
              </option>
            ))}
          </select>
        )}
        {reference && <div className="space-y-2">
          <p className="break-all font-mono">@wisnip/resource/{reference.id}</p>
          {!current && (sameResource ? selectedHistory : referenceHistory) && <p role="alert">The pinned revision is unavailable.</p>}
          <ReferenceEditor key={JSON.stringify(reference)} reference={reference} revisions={revisions}
            save={(revision, parameters) => onUpdate(reference.id, revision, parameters)} />
          <button className={control} onClick={() => onRemove(reference.id)}>Remove reference</button>
        </div>}
      </>}
    </div>
  );
}

function useRevisionHistory(id?: string) {
  const [loaded, setLoaded] = useState<{ id: string; revisions?: LibraryRevision[]; error?: string }>();
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    loadLibrary(controller.signal, id).then(revisions => {
      if (!controller.signal.aborted) setLoaded({ id, revisions });
    }).catch(error => {
      if (!controller.signal.aborted) setLoaded({ id, error: String(error) });
    });
    return () => controller.abort();
  }, [id]);
  return loaded?.id === id ? [loaded?.revisions, loaded?.error] as const : [undefined, undefined] as const;
}

function ReferenceEditor({ reference, revisions, save }: {
  reference: ResourceReference;
  revisions: LibraryRevision[];
  save: (revision: LibraryRevision, parameters: JsonObject) => boolean;
}) {
  const [revisionId, setRevisionId] = useState(reference.revisionId);
  const [error, setError] = useState("");
  const revision = revisions.find((entry) => entry.revisionId === revisionId);
  return (
    <form className="space-y-2" onSubmit={(event) => {
      event.preventDefault();
      if (!revision) return;
      const form = new FormData(event.currentTarget);
      try {
        const values = Object.fromEntries(revision.parameters.map(({ name }) => {
          try {
            return [name, JSON.parse(String(form.get(name)))];
          } catch {
            throw new Error(`Enter a valid JSON value for "${name}".`);
          }
        }));
        setError("");
        save(revision, values);
      } catch (error) {
        setError(error instanceof Error ? error.message : String(error));
      }
    }}>
      <label className="flex items-center gap-2">
        Pinned revision
        <select className={control} value={revisionId} onChange={(e) => setRevisionId(e.target.value)}>
          {!revisions.some((item) => item.revisionId === reference.revisionId) &&
            <option value={reference.revisionId}>Unavailable</option>}
          {revisions.map((item) => <option key={item.revisionId} value={item.revisionId}>
            {item.createdAt} · {item.revisionId.slice(0, 8)}
          </option>)}
        </select>
      </label>
      {revision?.parameters.map((parameter) => (
        <label key={revisionId + parameter.name} className="flex items-center gap-2">
          {parameter.label || parameter.name}
          <input className={control} name={parameter.name} required
            title={parameter.description}
            defaultValue={JSON.stringify(Object.hasOwn(reference.parameters, parameter.name)
              ? reference.parameters[parameter.name] : parameter.defaultValue)} />
        </label>
      ))}
      {revision && <button className={control}>Apply resource settings</button>}
      {error && <p role="alert" className="text-red-500">{error}</p>}
    </form>
  );
}
