import { describe, expect, it } from "vitest";
import { createAudio, createProduction, createScene, createVisual } from "../app/production/create";
import { validateProduction } from "../app/production/validation";
import { applyAuthoring, changedVisualSources, scopedText, type Creation } from "../app/studio/scoped-editor";
import { StudioDocument } from "../app/studio/document";

const all = { kind: "production" } as const;
const text = (value: unknown) => JSON.stringify(value);
const code = { language: "jsx", source: "export default () => <span>Example</span>" } as const;
const { id: _visual, ...visual } = createVisual("Illustration", 30);
const { id: _clip, ...narration } = createAudio({ type: "narration", text: "Example", voice: "am_onyx", language: "en" }, "Narrator", "narration", 30);
const { id: _audio, ...audio } = createAudio({ type: "code", code: { language: "javascript", source: '{"notes":[]}' } }, "Piano", "score", 30);
const libraryId = crypto.randomUUID();
const subtitle = { language: "en", label: "English", style: { fontSize: 22 }, cues: [
  { text: "Motion", startFrame: 0, durationInFrames: 15, libraryReferences: [{ entryId: libraryId, start: 0, end: 6 }] },
] };
const scene = { name: "Explanation", properties: { background: "#112233" }, durationInFrames: 60, code,
  visuals: [{ ...visual, code, children: [{ ...visual, name: "Detail", resourceRefId: "asset" }] }],
  audio: [narration, audio], subtitles: [subtitle] };
const resource = { id: "asset", resourceId: crypto.randomUUID(), revisionId: crypto.randomUUID(), parameters: { id: "authored-id" } };

describe("Studio JSON authoring", () => {
  it("normalises the full structure and keeps canonical validation strict", () => {
    const existing = createProduction();
    const { id: omitted, ...base } = existing;
    const input = { ...base, title: "New title", resources: [resource, { ...resource, id: undefined, resourceId: crypto.randomUUID() }], scenes: [scene] };
    expect(validateProduction(input).success).toBe(false);
    const { production } = applyAuthoring(existing, all, text(input));
    expect(validateProduction(production).success).toBe(true);
    expect(production).toMatchObject({ id: existing.id, format: "wisnip-production", version: 1, title: "New title" });
    const authored = production.scenes[0];
    expect(authored.audio.map(clip => clip.category)).toEqual(["narration", "score"]);
    expect(authored.visuals[0].children[0].resourceRefId).toBe(resource.id);
    expect(authored.subtitles[0].cues[0].libraryReferences?.[0].entryId).toBe(libraryId);
    expect(production.resources[0]).toEqual(resource);
    expect(production.resources[1].id).toEqual(expect.any(String));
    expect(applyAuthoring(production, all, scopedText(production, all)).production).toEqual(production);
    const withoutForeignId = applyAuthoring(existing, all, text({ ...production, id: crypto.randomUUID() }), { replace: true });
    expect(withoutForeignId.production).toEqual(production);
  });

  it("adds a complete scene and creates every component directly, then edits them in place", () => {
    let p = createProduction();
    const initial = p.scenes[0];
    p.resources = [resource];
    const inserted = applyAuthoring(p, all, text(scene), { create: { kind: "scene", sceneId: initial.id } });
    p = inserted.production;
    expect(p.scenes[0]).toEqual(initial);
    expect(p.scenes[1].visuals[0].children).toHaveLength(1);
    const kinds = [["visual", visual], ["narration", narration], ["audio", audio], ["subtitle", subtitle]] as const;
    for (const [kind, payload] of kinds) {
      const create: Creation = { kind, sceneId: initial.id };
      const next = applyAuthoring(p, all, text(payload), { create });
      const target = JSON.parse(scopedText(next.production, next.scope));
      expect(target.id).toEqual(expect.any(String));
      const patched = applyAuthoring(next.production, next.scope, text({ ...target, id: undefined }));
      expect(patched.production).toEqual(next.production);
      expect(next.production.scenes[1]).toEqual(p.scenes[1]);
      p = next.production;
    }
    const parent = p.scenes[0].visuals[0];
    const child = applyAuthoring(p, all, text({ ...visual, name: "Nested" }),
      { create: { kind: "visual", sceneId: initial.id, parentId: parent.id } });
    expect(child.production.scenes[0].visuals[0].children[0].name).toBe("Nested");
  });

  it("preserves named children without IDs and refuses ambiguous or conflicting edits atomically", () => {
    const p = createProduction();
    const s = p.scenes[0];
    s.visuals = [createVisual("Left"), createVisual("Right")];
    const scope = { kind: "scene", sceneId: s.id, id: s.id } as const;
    const raw = { ...s, id: undefined, visuals: [...s.visuals].reverse().map(item => ({ ...item, id: undefined, enabled: false })) };
    const next = applyAuthoring(p, scope, text(raw)).production;
    expect(next.scenes[0].visuals.map(item => item.id)).toEqual(s.visuals.map(item => item.id).reverse());
    const doc = new StudioDocument(p);
    const duplicate = { ...s, visuals: [s.visuals[0], s.visuals[0]] };
    expect(doc.edit(draft => Object.assign(draft, applyAuthoring(draft, scope, text(duplicate)).production))).toMatchObject({
      success: false, issues: [{ message: expect.stringContaining("Duplicate ID") }],
    });
    expect(doc.getSnapshot().production).toEqual(p);
    expect(() => applyAuthoring(p, scope, text({ ...s, visuals: [raw.visuals[0], raw.visuals[0]] }))).toThrow("Multiple components match");
    expect(() => applyAuthoring(p, scope, text({ ...s, visuals: [{ ...visual, resourceRefId: "missing" }] }))).toThrow("Unknown resource reference");
    expect(() => applyAuthoring(p, scope, "{")).toThrow("Malformed JSON");
  });

  it("keeps prepared narration across unrelated edits and clears inherited stale preparation after a source change", () => {
    const p = createProduction();
    const s = p.scenes[0];
    const clip = { ...narration, id: crypto.randomUUID(), source: { ...narration.source,
      preparedResourceRefId: resource.id, preparedKey: "1".repeat(64) } };
    s.audio = [clip];
    p.resources = [resource];
    const scope = { kind: "audio", sceneId: s.id, id: clip.id } as const;
    const stripped = { ...narration, volume: 0.5 };
    const next = applyAuthoring(p, scope, text(stripped)).production;
    expect(next.scenes[0].audio[0]).toMatchObject({ source: clip.source, volume: 0.5 });
    expect(applyAuthoring(p, all, text({ ...p, resources: [], scenes: [{ ...s, audio: [stripped] }] })).production.resources).toEqual([resource]);
    const stale = applyAuthoring(p, scope, text({ ...clip, source: { ...clip.source, text: "New text" } })).production;
    expect(stale.scenes[0].audio[0].source).not.toHaveProperty("preparedResourceRefId");
  });

  it("handles a large production and checks only changed executable sources", () => {
    const existing = createProduction();
    const input = { ...existing, scenes: Array.from({ length: 150 }, (_, i) => ({
      ...createScene("Scene " + i, 60), id: undefined, code, visuals: Array.from({ length: 12 }, (_, j) => ({ ...visual, name: "Layer " + j })),
    })) };
    const result = applyAuthoring(existing, all, text(input)).production;
    const ids = result.scenes.flatMap(s => [s.id, ...s.visuals.map(v => v.id)]);
    expect(new Set(ids).size).toBe(1950);
    const updated = structuredClone(result);
    updated.scenes[80].code!.source = "export default () => null";
    expect(changedVisualSources(result, updated).map(item => item.path)).toEqual(["scenes.80.code"]);
  });
});
