import type { AudioElement, Production, ResourceReference } from "../production/types";
import { createId } from "../production/create";
import { validateProduction } from "../production/validation";
import { narrationSourceIdentity } from "./narration-commands";
import { locateVisual } from "./visual-authoring";

export type Scope = { kind: "production" } | { kind: "scene" | "visual" | "audio" | "subtitle"; sceneId: string; id: string };
export type Creation = { kind: "scene" | "visual" | "audio" | "narration" | "subtitle"; sceneId: string; parentId?: string };
type Node = Record<string, unknown>;
type Kind = "production" | "scene" | "visual" | "audio" | "subtitle" | "cue" | "resource";

const collections: Partial<Record<Kind, Record<string, Kind>>> = {
  production: { resources: "resource", scenes: "scene" },
  scene: { visuals: "visual", audio: "audio", subtitles: "subtitle" },
  visual: { children: "visual" },
  subtitle: { cues: "cue" },
};

function object(value: unknown): Node | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Node : undefined;
}

function identity(kind: Kind, node: Node) {
  const fields = kind === "resource" ? ["resourceId", "revisionId"] :
    kind === "subtitle" ? ["language", "label"] :
    kind === "cue" ? ["text", "startFrame", "durationInFrames"] :
    kind === "audio" ? ["name", "category"] : ["name"];
  return fields.every(field => node[field] !== undefined) ? JSON.stringify(fields.map(field => node[field])) : undefined;
}

function walk(value: unknown, kind: Kind, visit: (node: Node, kind: Kind) => void) {
  const node = object(value);
  if (!node) return;
  visit(node, kind);
  for (const [field, child] of Object.entries(collections[kind] ?? {})) {
    const items = node[field];
    if (Array.isArray(items)) items.forEach(item => walk(item, child, visit));
  }
}

function normalize(raw: Node, kind: Kind, prior: unknown, production: Production, path: string) {
  const reserved = new Set<string>();
  const oldById = new Map<string, Node>();
  walk(production, "production", node => {
    if (typeof node.id === "string") {
      reserved.add(node.id);
      oldById.set(node.id, node);
    }
  });
  walk(raw, kind, node => { if (typeof node.id === "string") reserved.add(node.id); });

  function assign(node: Node, type: Kind, previous: Node | undefined, at: string) {
    if (node.id === undefined) {
      if (typeof previous?.id === "string") node.id = previous.id;
      else {
        let id: string;
        do { id = createId(); } while (reserved.has(id));
        reserved.add(id);
        node.id = id;
      }
    }
    for (const [field, child] of Object.entries(collections[type] ?? {})) {
      const next = node[field];
      if (!Array.isArray(next)) continue;
      const before = previous?.[field];
      const old = Array.isArray(before) ? before.map(object).filter((entry): entry is Node => !!entry) : [];
      const explicit = new Set<unknown>(next.map(entry => object(entry)?.id).filter(id => id !== undefined));
      const oldIds = new Map(old.map(entry => [entry.id, entry]));
      const available = new Map<string, Node[]>();
      for (const entry of old) {
        const key = identity(child, entry);
        if (key !== undefined && !explicit.has(entry.id)) {
          const matches = available.get(key) ?? [];
          matches.push(entry);
          available.set(key, matches);
        }
      }
      const counts = new Map<string, number>();
      for (const value of next) {
        const entry = object(value);
        if (!entry || entry.id !== undefined) continue;
        const key = identity(child, entry);
        if (key !== undefined) counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      next.forEach((value, index) => {
        const entry = object(value);
        if (!entry) return;
        const key = identity(child, entry);
        const matches = key === undefined ? [] : available.get(key) ?? [];
        const location = at + "." + field + "." + index;
        if (entry.id === undefined && matches.length && (matches.length !== 1 || counts.get(key!) !== 1)) {
          throw new Error(location + ".id: Multiple components match. Keep their IDs from the current JSON to identify them.");
        }
        assign(entry, child, entry.id === undefined ? matches[0] : oldIds.get(entry.id), location);
      });
    }
  }

  assign(raw, kind, object(prior), path);
  return oldById;
}

function preserveNarration(candidate: Production, previous: Production, oldById: Map<string, Node>) {
  if (!Array.isArray(candidate.resources) || !Array.isArray(candidate.scenes)) return;
  const current = new Map(candidate.resources.flatMap(ref => object(ref) ? [[ref.id, ref] as const] : []));
  const old = new Map(previous.resources.map(ref => [ref.id, ref]));
  for (const scene of candidate.scenes) {
    if (!Array.isArray(scene?.audio)) continue;
    for (const clip of scene.audio) {
      if (clip?.source?.type !== "narration") continue;
      const prior = oldById.get(clip.id) as AudioElement | undefined;
      if (prior?.source?.type !== "narration") continue;
      const { preparedKey, preparedResourceRefId } = prior.source;
      if (!preparedResourceRefId) continue;
      const same = narrationSourceIdentity(prior) === narrationSourceIdentity(clip);
      const source = clip.source;
      if (!same) {
        if (source.preparedResourceRefId === preparedResourceRefId && source.preparedKey === preparedKey) {
          delete source.preparedResourceRefId;
          delete source.preparedKey;
        }
        continue;
      }
      if ((source.preparedResourceRefId !== undefined && source.preparedResourceRefId !== preparedResourceRefId) ||
          (source.preparedKey !== undefined && source.preparedKey !== preparedKey)) continue;
      const saved = old.get(preparedResourceRefId);
      const supplied = current.get(preparedResourceRefId);
      if (!saved || (supplied && !sameResource(saved, supplied))) continue;
      if (!supplied) {
        candidate.resources.push(structuredClone(saved));
        current.set(saved.id, saved);
      }
      source.preparedResourceRefId ??= preparedResourceRefId;
      if (preparedKey) source.preparedKey ??= preparedKey;
    }
  }
}

function sameResource(a: ResourceReference, b: ResourceReference) {
  return a.resourceId === b.resourceId && a.revisionId === b.revisionId;
}

function findScene(p: Production, id: string) {
  return p.scenes.find(scene => scene.id === id);
}

export function scopeValue(p: Production, scope: Scope) {
  if (scope.kind === "production") return p;
  const scene = findScene(p, scope.sceneId);
  if (!scene) return;
  if (scope.kind === "scene") return scene;
  if (scope.kind === "visual") return locateVisual(scene.visuals, scope.id)?.value;
  if (scope.kind === "audio") return scene.audio.find(clip => clip.id === scope.id);
  return scene.subtitles.find(track => track.id === scope.id);
}

export function scopedText(p: Production, scope: Scope) {
  const value = scopeValue(p, scope);
  return value ? JSON.stringify(value, null, 2) : "";
}

/** Build and validate a private candidate before touching the editing transaction. */
export function applyAuthoring(p: Production, scope: Scope, text: string, options: { create?: Creation; replace?: boolean } = {}): { production: Production; scope: Scope } {
  let raw: Node | undefined;
  try { raw = object(JSON.parse(text)); }
  catch (error) { throw new Error("Malformed JSON. " + (error instanceof Error ? error.message : String(error))); }
  if (!raw) throw new Error("Expected a JSON object.");
  const creation = options.create;
  const kind = creation?.kind === "narration" ? "audio" : creation?.kind ?? scope.kind;
  const previous = creation ? undefined : scopeValue(p, scope);
  if (!creation && !previous) throw new Error("The selected component no longer exists.");
  if (kind === "production" && options.replace) raw.id = p.id;
  if (previous && raw.id !== undefined && raw.id !== previous.id)
    throw new Error(kind + ".id: Keep the current ID or omit it to edit this component.");
  if (creation?.kind === "narration" && object(raw.source)?.type !== "narration")
    throw new Error("audio.source.type: Use narration for a narration clip.");
  const oldById = normalize(raw, kind, previous, p, kind);
  let candidate = structuredClone(p);
  let next: Scope = scope;
  if (kind === "production") candidate = raw as unknown as Production;
  else {
    const sceneId = creation?.sceneId ?? (scope.kind === "production" ? "" : scope.sceneId);
    const scene = findScene(candidate, sceneId);
    const id = raw.id as string;
    if (kind === "scene") {
      const value = raw as unknown as Production["scenes"][number];
      if (creation) candidate.scenes.push(value);
      else candidate.scenes[candidate.scenes.findIndex(item => item.id === sceneId)] = value;
      next = { kind, id, sceneId: id };
    } else {
      if (!scene) throw new Error("The selected scene no longer exists.");
      if (kind === "visual") {
        const value = raw as unknown as typeof scene.visuals[number];
        if (creation) {
          const parent = creation.parentId && locateVisual(scene.visuals, creation.parentId);
          if (creation.parentId && !parent) throw new Error("The parent visual no longer exists.");
          (parent ? parent.value.children : scene.visuals).push(value);
        } else {
          const hit = locateVisual(scene.visuals, id)!;
          hit.list[hit.index] = value;
        }
      } else if (kind === "audio") {
        const value = raw as unknown as typeof scene.audio[number];
        if (creation) scene.audio.push(value);
        else scene.audio[scene.audio.findIndex(clip => clip.id === id)] = value;
      } else {
        const value = raw as unknown as typeof scene.subtitles[number];
        if (creation) scene.subtitles.push(value);
        else scene.subtitles[scene.subtitles.findIndex(track => track.id === id)] = value;
      }
      next = { kind, id, sceneId };
    }
  }
  preserveNarration(candidate, p, oldById);
  const result = validateProduction(candidate);
  if (!result.success) throw new Error(result.issues.map(issue => (issue.path || kind) + ": " + issue.message).join("\n"));
  return { production: result.production, scope: next };
}

export function changedVisualSources(previous: Production, next: Production) {
  type Source = NonNullable<Production["scenes"][number]["code"]>;
  function sources(p: Production) {
    const entries: { id: string; code: Source; path: string }[] = [];
    function add(node: { id: string; code?: Source }, path: string) {
      if (node.code) entries.push({ id: node.id, code: node.code, path: path + ".code" });
    }
    function visuals(items: Production["scenes"][number]["visuals"], path: string) {
      items.forEach((item, index) => {
        const location = path + "." + index;
        add(item, location);
        visuals(item.children, location + ".children");
      });
    }
    p.scenes.forEach((scene, index) => {
      add(scene, "scenes." + index);
      visuals(scene.visuals, "scenes." + index + ".visuals");
    });
    return entries;
  }
  const prior = new Map(sources(previous).map(entry => [entry.id, entry.code]));
  return sources(next).filter(entry => {
    const code = prior.get(entry.id);
    return code?.language !== entry.code.language || code.source !== entry.code.source;
  });
}
