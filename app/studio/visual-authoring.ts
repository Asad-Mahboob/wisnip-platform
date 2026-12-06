import type { Production, VisualElement } from "../production/types";
import { createId } from "../production/create";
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
