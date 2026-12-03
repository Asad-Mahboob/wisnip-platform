import type { Production, VisualElement } from "../production/types";
import { createId } from "../production/create";
import { validateProduction } from "../production/validation";

// Import is a replacement transaction, not a positional merge.
export function importProduction(target: Production, text: string) {
  const raw = JSON.parse(text);
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("Expected a production object");
  const refs = new Map<string, string>();
  const array = (value: unknown): any[] => {
    if (!Array.isArray(value)) throw new Error("Expected an array");
    return value;
  };
  const object = (value: any) => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("Expected an element object");
    return value;
  };
  const renew = (value: any) => {
    object(value);
    value.id = createId();
  };
  raw.id = target.id;
  raw.title = target.title;
  for (const r of array(raw.resources)) {
    object(r);
    const old = r.id ?? createId();
    if (typeof old !== "string" || !old || refs.has(old))
      throw new Error("Resource references require unique local aliases");
    renew(r);
    refs.set(old, r.id);
  }
  function reference(value: any, key: string) {
    if (value[key] === undefined) return;
    const id = refs.get(value[key]);
    if (!id) throw new Error("Unknown resource reference: " + value[key]);
    value[key] = id;
  }
  function visual(v: any) {
    renew(v);
    reference(v, "resourceRefId");
    array(v.children).forEach(visual);
  }
  for (const s of array(raw.scenes)) {
    renew(s);
    array(s.visuals).forEach(visual);
    for (const a of array(s.audio)) {
      renew(a);
      object(a.source);
      reference(a.source, "resourceRefId");
      reference(a.source, "preparedResourceRefId");
    }
    for (const t of array(s.subtitles)) {
      renew(t);
      array(t.cues).forEach(renew);
    }
  }
  // Resource aliases may also be embedded in executable source. Until an alias
  // migration contract exists, preserve those aliases instead of rewriting code.
  for (const r of raw.resources) {
    for (const [old, id] of refs) if (r.id === id) r.id = old;
  }
  const reverse = new Map([...refs].map(([old, id]) => [id, old]));
  function restore(v: any, key: string) {
    if (reverse.has(v[key])) v[key] = reverse.get(v[key]);
  }
  function restoreVisual(v: any) {
    restore(v, "resourceRefId");
    v.children.forEach(restoreVisual);
  }
  for (const s of raw.scenes) {
    s.visuals.forEach(restoreVisual);
    for (const a of s.audio) {
      restore(a.source, "resourceRefId");
      restore(a.source, "preparedResourceRefId");
    }
  }
  const result = validateProduction(raw);
  if (!result.success)
    throw new Error(
      result.issues.map((i) => `${i.path}: ${i.message}`).join("\n"),
    );
  Object.assign(target, result.production);
}
export function locateVisual(
  list: VisualElement[],
  id: string,
): { list: VisualElement[]; index: number; value: VisualElement } | undefined {
  for (let index = 0; index < list.length; index++) {
    const value = list[index];
    if (value.id === id) return { list, index, value };
    const nested = locateVisual(value.children, id);
    if (nested) return nested;
  }
}
export function duplicateVisual(list: VisualElement[], id: string) {
  const hit = locateVisual(list, id);
  if (!hit) throw new Error("Visual not found");
  const copy = structuredClone(hit.value);
  function renew(v: VisualElement) {
    v.id = createId();
    v.children.forEach(renew);
  }
  renew(copy);
  copy.name += " copy";
  hit.list.splice(hit.index + 1, 0, copy);
}
export function moveVisual(list: VisualElement[], id: string, delta: number) {
  const hit = locateVisual(list, id);
  if (!hit) throw new Error("Visual not found");
  const next = hit.index + delta;
  if (next < 0 || next >= hit.list.length) return;
  hit.list.splice(hit.index, 1);
  hit.list.splice(next, 0, hit.value);
}
