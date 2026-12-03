import { useState } from "react";
import { componentSchema, componentSubtree, createComponent, duplicateComponentSubtree,
  type ResourceComponent } from "../../resources/authoring";
import type { Resource } from "../../resources/types";

const field = "rounded border border-border bg-page px-2 py-1 text-xs";
const axes = ["X", "Y", "Z"] as const;
const kinds = ["group", "mesh", "bone", "light"] as const;

export function ResourceComponents({ resource, selected, select, apply, locked, pending, onPending }: {
  resource: Resource;
  selected: string | null;
  select: (id: string | null) => void;
  apply: (resource: Resource) => boolean;
  locked: boolean;
  pending: boolean;
  onPending: (pending: boolean) => void;
}) {
  const [filter, setFilter] = useState("");
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [newKind, setNewKind] = useState<ResourceComponent["kind"]>("mesh");
  const components = resource.authoring?.components;
  if (!components) return null;
  const node = components.find(({ id }) => id === selected);
  const descendants = node ? new Set(componentSubtree(components, node.id).map(({ id }) => id)) : new Set<string>();
  const tree = new Map<string | null, ResourceComponent[]>();
  const byId = new Map(components.map((component) => [component.id, component]));
  for (const component of components) {
    const siblings = tree.get(component.parentId) ?? [];
    siblings.push(component);
    tree.set(component.parentId, siblings);
  }
  const query = filter.trim().toLowerCase();
  const matches = new Set<string>();
  if (query) for (const component of components) {
    if (!component.name.toLowerCase().includes(query)) continue;
    let cursor: ResourceComponent | undefined = component;
    while (cursor && !matches.has(cursor.id)) {
      matches.add(cursor.id);
      cursor = cursor.parentId === null ? undefined : byId.get(cursor.parentId);
    }
  }
  const path = [];
  let cursor = node;
  while (cursor) {
    path.unshift(cursor.name);
    cursor = cursor.parentId === null ? undefined : byId.get(cursor.parentId);
  }
  function commit(next: ResourceComponent[]): boolean {
    return apply({ ...resource, authoring: { version: 1, components: next } });
  }
  function replace(next: ResourceComponent): boolean {
    return commit(components!.map((item) => item.id === next.id ? next : item));
  }
  function branches(parent: string | null) {
    return <ul className="border-l border-border pl-2">
      {(tree.get(parent) ?? []).filter(({ id }) => !query || matches.has(id)).map((entry) => {
        const closed = !query && collapsed.includes(entry.id);
        const hasChildren = tree.has(entry.id);
        return <li key={entry.id}>
          <div className="flex items-center">
            {hasChildren && <button type="button" className="w-5 shrink-0" aria-expanded={!closed}
              aria-label={closed ? "Expand " + entry.name : "Collapse " + entry.name}
              onClick={() => setCollapsed(closed ? collapsed.filter((id) => id !== entry.id) : [...collapsed, entry.id])}>
              {closed ? "▸" : "▾"}
            </button>}
            <button type="button" aria-pressed={entry.id === selected}
              className={`min-w-0 flex-1 truncate px-1 py-1 text-left ${entry.id === selected ? "bg-soft font-medium" : ""}`}
              disabled={pending}
              onClick={() => select(entry.id)}>{entry.name} <span className="text-muted">· {entry.kind}</span></button>
          </div>
          {!closed && hasChildren && branches(entry.id)}
        </li>;
      })}
    </ul>;
  }
  return <section className="min-w-0 space-y-3 p-2 text-xs">
    <h2 className="font-semibold">Components</h2>
    <input className={field + " w-full"} placeholder="Search components" aria-label="Search components"
      value={filter} onChange={(event) => setFilter(event.target.value)} />
    <div className="max-h-48 overflow-auto">{branches(null)}</div>
    <fieldset disabled={locked} className="space-y-2 disabled:opacity-50">
      <div className="flex flex-wrap gap-1">
        <select className={field} aria-label="Component kind" value={newKind}
          onChange={(event) => setNewKind(event.target.value as ResourceComponent["kind"])}>
          {kinds.map((kind) => <option key={kind}>{kind}</option>)}
        </select>
        <button type="button" className={field} disabled={pending} onClick={() => {
          const created = createComponent(newKind, node?.id ?? null);
          if (commit([...components, created])) select(created.id);
        }}>{node ? "Add child" : "Add component"}</button>
        {node && <button type="button" className={field} disabled={pending} onClick={() => select(null)}>Select root</button>}
      </div>
      {node && <>
        <h3 className="break-words font-semibold">{[resource.name, ...path].join(" / ")}</h3>
        <div className="flex flex-wrap gap-1">
          <button type="button" className={field} disabled={pending} onClick={() => {
            const copies = duplicateComponentSubtree(components, node.id);
            const copy = copies.find((item) => item.parentId === node.parentId);
            if (commit([...components, ...copies]) && copy) select(copy.id);
          }}>Duplicate branch</button>
          <button type="button" className={field} disabled={pending} onClick={() => {
            if (commit(components.filter(({ id }) => !descendants.has(id)))) select(node.parentId);
          }}>Remove branch</button>
          {[-1, 1].map((direction) => {
            const siblings = tree.get(node.parentId)!;
            const neighbor = siblings[siblings.findIndex(({ id }) => id === node.id) + direction];
            return <button type="button" className={field} key={direction} disabled={!neighbor || pending}
              onClick={() => {
                const next = [...components];
                const from = next.indexOf(node);
                const to = next.indexOf(neighbor);
                [next[from], next[to]] = [next[to], next[from]];
                commit(next);
              }}>{direction < 0 ? "Move up" : "Move down"}</button>;
          })}
        </div>
        <label className="block">Parent
          <select className={field + " ml-2"} value={node.parentId ?? ""} disabled={pending} onChange={(event) =>
            replace({ ...node, parentId: event.target.value || null })}>
            <option value="">Root</option>
            {components.filter(({ id }) => !descendants.has(id)).map((parent) =>
              <option value={parent.id} key={parent.id}>{parent.name}</option>)}
          </select>
        </label>
        <Inspector key={node.id} node={node} replace={replace} onPending={onPending} />
      </>}
    </fieldset>
  </section>;
}

function Inspector({ node, replace, onPending }: {
  node: ResourceComponent;
  replace: (node: ResourceComponent) => boolean;
  onPending: (pending: boolean) => void;
}) {
  function setNumber(value: string, update: (value: number) => ResourceComponent) {
    if (value.trim() && Number.isFinite(Number(value))) replace(update(Number(value)));
  }
  const serialized = JSON.stringify(node, null, 2);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
  return <>
    <fieldset disabled={draft !== null} className="space-y-2 disabled:opacity-50">
      <label className="block">Name <input className={field} key={node.name} defaultValue={node.name}
        onBlur={(event) => {
          const value = event.target.value.trim();
          if (value && value !== node.name) replace({ ...node, name: value });
        }} /></label>
      <label className="flex items-center gap-1">
        <input type="checkbox" checked={node.visible} onChange={(event) => replace({ ...node, visible: event.target.checked })} /> Visible
      </label>
      {(["position", "rotation", "scale"] as const).map((key) => <div key={key}>
        <span className="capitalize">{key}{key === "rotation" ? " (radians)" : ""}</span>
        <div className="grid grid-cols-3 gap-1">
          {axes.map((axis, index) => <label key={axis}>{axis}
            <input type="number" step="any" className={field + " w-full"} key={node[key][index]}
              defaultValue={node[key][index]} onBlur={(event) => setNumber(event.target.value, (value) => {
                const vector = [...node[key]] as [number, number, number];
                vector[index] = value;
                return { ...node, [key]: vector };
              })} />
          </label>)}
        </div>
      </div>)}
      {node.kind === "mesh" && <>
        <label className="block">Geometry
          <select className={field + " ml-2"} value={node.geometry.kind} onChange={(event) => {
            switch (event.target.value) {
              case "box": replace({ ...node, geometry: { kind: "box", width: 1, height: 1, depth: 1 } }); break;
              case "sphere": replace({ ...node, geometry: { kind: "sphere", radius: 0.5 } }); break;
              case "cylinder": replace({ ...node, geometry: { kind: "cylinder", radius: 0.5, height: 1 } }); break;
            }
          }}><option>box</option><option>sphere</option><option>cylinder</option></select>
        </label>
        {Object.entries(node.geometry).filter(([key]) => key !== "kind").map(([key, value]) =>
          <label className="flex items-center justify-between gap-2" key={key}>{key}
            <input type="number" step="any" className={field + " w-20"} key={value} defaultValue={value}
              onBlur={(event) => setNumber(event.target.value, (value) => ({ ...node, geometry: { ...node.geometry, [key]: value } }))} />
          </label>)}
        {Object.entries(node.material).map(([key, value]) =>
          <label className="flex items-center justify-between gap-2" key={key}>{key}
            {typeof value === "string" ?
              <input type="color" value={value} onChange={(event) => replace({ ...node, material: { ...node.material, [key]: event.target.value } })} /> :
              <input type="number" step="any" className={field + " w-20"} key={value} defaultValue={value}
                onBlur={(event) => setNumber(event.target.value, (value) => ({ ...node, material: { ...node.material, [key]: value } }))} />}
          </label>)}
      </>}
      {node.kind === "light" && <>
        <label>Light color <input type="color" value={node.color} onChange={(event) => replace({ ...node, color: event.target.value })} /></label>
        <label>Intensity <input className={field} type="number" min={0} step="any" key={node.intensity}
          defaultValue={node.intensity} onBlur={(event) => setNumber(event.target.value, (intensity) => ({ ...node, intensity }))} /></label>
      </>}
    </fieldset>
    <label className="block">Component definition
      <textarea className={field + " block h-36 w-full font-mono"} value={draft ?? serialized}
        onChange={(event) => { setDraft(event.target.value); onPending(true); }} spellCheck={false} />
    </label>
    {draft !== null && <div className="flex gap-1">
      <button type="button" className={field} onClick={() => {
        try {
          const next = componentSchema.parse(JSON.parse(draft));
          if (next.id !== node.id) throw new Error("Component identity cannot change.");
          if (replace(next)) { setError(""); setDraft(null); onPending(false); }
        } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
      }}>Apply component</button>
      <button type="button" className={field} onClick={() => { setDraft(null); setError(""); onPending(false); }}>Discard component edits</button>
    </div>}
    {error && <p role="alert" className="whitespace-pre-wrap text-red-500">{error}</p>}
  </>;
}
