import { z } from "zod";

// Public playback validates in a worker. Build the authoring graph only when parsed.
export const componentSchema = z.lazy(() => {
  const vector = z.tuple([z.number(), z.number(), z.number()]);
  const color = z.string().regex(/^#[0-9a-f]{6}$/i);
  const positive = z.number().positive();
  const geometry = z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("box"), width: positive, height: positive, depth: positive }),
    z.strictObject({ kind: z.literal("sphere"), radius: positive }),
    z.strictObject({ kind: z.literal("cylinder"), radius: positive, height: positive }),
  ]);
  const material = z.strictObject({
    color,
    opacity: z.number().min(0).max(1),
    roughness: z.number().min(0).max(1),
    metalness: z.number().min(0).max(1),
    emissive: color,
    emissiveIntensity: z.number().nonnegative(),
  });
  const base = {
    id: z.string().min(1).max(100),
    parentId: z.string().nullable(),
    name: z.string().trim().min(1),
    position: vector,
    rotation: vector,
    scale: vector,
    visible: z.boolean(),
  };
  return z.discriminatedUnion("kind", [
    z.strictObject({ ...base, kind: z.literal("group") }),
    z.strictObject({ ...base, kind: z.literal("bone") }),
    z.strictObject({ ...base, kind: z.literal("mesh"), geometry, material }),
    z.strictObject({ ...base, kind: z.literal("light"), color, intensity: z.number().nonnegative() }),
  ]);
});
export type ResourceComponent = z.infer<typeof componentSchema>;

export const resourceAuthoringSchema = z.strictObject({
  version: z.literal(1),
  components: z.array(componentSchema).max(1000),
}).superRefine(({ components }, ctx) => {
  const parents = new Map<string, string | null>();
  for (const [index, node] of components.entries()) {
    if (parents.has(node.id)) {
      ctx.addIssue({ code: "custom", path: ["components", index, "id"], message: "Duplicate component ID." });
    }
    parents.set(node.id, node.parentId);
  }
  for (const [index, node] of components.entries()) {
    let parent = node.parentId;
    const visited = new Set([node.id]);
    while (parent !== null) {
      if (visited.has(parent) || !parents.has(parent)) {
        ctx.addIssue({
          code: "custom", path: ["components", index, "parentId"],
          message: visited.has(parent) ? "Component hierarchy contains a cycle." : "Parent component does not exist.",
        });
        break;
      }
      visited.add(parent);
      parent = parents.get(parent)!;
    }
  }
});

export type ResourceAuthoring = z.infer<typeof resourceAuthoringSchema>;

export function createComponent(kind: ResourceComponent["kind"], parentId: string | null): ResourceComponent {
  const common = {
    id: crypto.randomUUID(), parentId, name: kind[0].toUpperCase() + kind.slice(1), visible: true,
    position: [0, 0, 0] as [number, number, number],
    rotation: [0, 0, 0] as [number, number, number],
    scale: [1, 1, 1] as [number, number, number],
  };
  switch (kind) {
    case "mesh": return { ...common, kind, geometry: { kind: "box", width: 1, height: 1, depth: 1 },
      material: { color: "#6b91d9", opacity: 1, roughness: 0.7, metalness: 0,
        emissive: "#000000", emissiveIntensity: 0 } };
    case "light": return { ...common, kind, color: "#ffffff", intensity: 2 };
    case "bone": return { ...common, kind };
    case "group": return { ...common, kind };
  }
}

export function componentSubtree(components: ResourceComponent[], rootId: string): ResourceComponent[] {
  const ids = new Set([rootId]);
  const children = new Map<string, string[]>();
  for (const { id, parentId } of components) {
    if (parentId === null) continue;
    const siblings = children.get(parentId) ?? [];
    siblings.push(id);
    children.set(parentId, siblings);
  }
  const stack = [rootId];
  while (stack.length) {
    for (const id of children.get(stack.pop()!) ?? []) {
      if (ids.has(id)) continue;
      ids.add(id);
      stack.push(id);
    }
  }
  return components.filter(({ id }) => ids.has(id));
}

export function duplicateComponentSubtree(components: ResourceComponent[], rootId: string): ResourceComponent[] {
  const originals = componentSubtree(components, rootId);
  const ids = new Map(originals.map(({ id }) => [id, crypto.randomUUID()]));
  return originals.map((original) => ({
    ...structuredClone(original),
    id: ids.get(original.id)!,
    name: original.id === rootId ? original.name + " copy" : original.name,
    parentId: original.parentId === null ? null : ids.get(original.parentId) ?? original.parentId,
  }));
}
