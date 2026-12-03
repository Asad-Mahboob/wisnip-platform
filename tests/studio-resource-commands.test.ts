import { describe, expect, it } from "vitest";
import { createProduction } from "../app/production";
import { StudioDocument } from "../app/studio/document";
import { insertLibraryResource, removeLibraryReference, updateLibraryReference } from "../app/studio/resource-commands";
import type { LibraryRevision } from "../app/studio/resource-library";

const revision: LibraryRevision = {
  id: "character",
  revisionId: "first-revision",
  name: "Character",
  target: "visual",
  kind: "character",
  sourceType: "code",
  mimeType: null,
  createdAt: "2026-12-03T00:00:00Z",
  parameters: [{
    name: "height", type: "number", label: "Height", description: "",
    required: true, defaultValue: 1, constraints: { min: 0.5 },
  }],
};

describe("Studio library commands", () => {
  it("creates independent instances, preserves aliases on revision changes, and supports undo", () => {
    const production = createProduction();
    const studio = new StudioDocument(production);
    const first = insertLibraryResource(production.scenes[0], revision, "visual");
    const second = insertLibraryResource(production.scenes[0], revision, "visual");
    expect(studio.edit(first.command).success).toBe(true);
    expect(studio.edit(second.command).success).toBe(true);
    const [a, b] = studio.getSnapshot().production.resources;
    expect(a.id).not.toBe(b.id);
    expect(first.visual?.resourceRefId).toBe(a.id);
    expect(second.visual?.resourceRefId).toBe(b.id);
    const newer = { ...revision, revisionId: "second-revision" };
    expect(studio.edit(updateLibraryReference(a.id, newer, { height: 0 })).success).toBe(false);
    expect(studio.edit(updateLibraryReference(a.id, newer, { height: 2 })).success).toBe(true);
    expect(studio.getSnapshot().production.resources).toEqual([
      { ...a, revisionId: newer.revisionId, parameters: { height: 2 } }, b,
    ]);
    studio.undo();
    expect(studio.getSnapshot().production.resources).toEqual([a, b]);
  });

  it("blocks deletion for direct references and scene import aliases", () => {
    const production = createProduction();
    const scene = production.scenes[0];
    const studio = new StudioDocument(production);
    const visual = insertLibraryResource(scene, revision, "visual");
    const imported = insertLibraryResource(scene, revision, "reference");
    studio.edit(visual.command);
    studio.edit(imported.command);
    const [direct, alias] = studio.getSnapshot().production.resources;
    expect(studio.edit(removeLibraryReference(direct.id)).success).toBe(false);
    expect(studio.edit((draft) => {
      draft.scenes[0].code = {
        language: "jsx", source: `import Character from "@wisnip/resource/${alias.id}";`,
      };
    }).success).toBe(true);
    expect(studio.edit(removeLibraryReference(alias.id)).success).toBe(false);
    studio.undo();
    expect(studio.edit(removeLibraryReference(alias.id)).success).toBe(true);
  });
});
