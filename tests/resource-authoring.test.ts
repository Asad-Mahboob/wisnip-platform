import "../app/runtime/visual/typescript-transpiler";
import { expect, it } from "vitest";
import { componentSubtree, createComponent, duplicateComponentSubtree } from "../app/resources/authoring";
import { createResource, createResourceRevision, validateResource, PreparedResources } from "../app/resources";
import { compileVisualResources } from "../app/runtime/visual/resource-compiler";

it("keeps component IDs across saved revisions and compiles an independent instance factory", () => {
  const resource = createResource("Tree", "environment", { type: "data", data: {} });
  const root = createComponent("group", null);
  const mesh = createComponent("mesh", root.id);
  mesh.position = [1, 2, 3];
  resource.authoring = { version: 1, components: [root, mesh] };
  const revised = createResourceRevision(resource);
  expect(revised.revisionId).not.toBe(resource.revisionId);
  expect(validateResource(JSON.parse(JSON.stringify(revised)))).toEqual({ success: true, resource: revised });
  const reference = { id: "tree", resourceId: revised.id, revisionId: revised.revisionId, parameters: {} };
  const compiled = compileVisualResources(new PreparedResources([{
    reference, parameters: {}, resolved: { resource: revised, dependencies: {} },
  }]));
  expect(compiled.references.get("tree")?.entryPoint).toBe("default");
  expect(compiled.modules[0].code).toContain("createResourceInstance");
  expect(compiled.modules[0].code).toContain(mesh.id);
});

it("duplicates children with new IDs and validates cycles without mutating the original hierarchy", () => {
  const root = createComponent("bone", null);
  const child = createComponent("mesh", root.id);
  const nodes = [root, child];
  const [copy, copiedChild] = duplicateComponentSubtree(nodes, root.id);
  expect(copy.id).not.toBe(root.id);
  expect(copiedChild.parentId).toBe(copy.id);
  expect(componentSubtree([...nodes, copy, copiedChild], root.id)).toEqual(nodes);
  const resource = createResource("Character", "character", { type: "data", data: {} });
  resource.authoring = { version: 1, components: [{ ...root, parentId: child.id }, child] };
  expect(validateResource(resource)).toMatchObject({ success: false, issues: [{ message: expect.stringContaining("cycle") }, { message: expect.stringContaining("cycle") }] });
  delete resource.authoring;
  expect(validateResource(resource).success).toBe(true);
});

it("compiles saved image dependencies into sandbox-local asset imports", () => {
  const image = createResource("Texture", "texture", {
    type: "asset", bucket: "private", path: "example.png",
    mimeType: "image/png", byteSize: 24, checksum: null,
  });
  const source = createResource("Panel", "object", { type: "code", entryPoint: "default", code: {
    language: "jsx", source: 'import image from "@wisnip/dependency/map"; export default () => <img src={image} />;',
  } });
  const reference = { id: "panel", resourceId: source.id, revisionId: source.revisionId, parameters: {} };
  const compiled = compileVisualResources(new PreparedResources([{
    reference, parameters: {}, resolved: { resource: source, dependencies: {
      map: { resource: image, dependencies: {} },
    } },
  }]));
  expect(compiled.modules[0].code).toContain("@wisnip/assets");
  expect(compiled.modules[1].imports["@wisnip/dependency/map"]).toBe(compiled.modules[0].id);
});
