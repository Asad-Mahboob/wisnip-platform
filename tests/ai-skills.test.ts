import { describe, expect, it } from "vitest";
import { builtinSkills, pinSkills, renderSkill, restorePinned, SkillCatalog, type SkillVersionRow } from "../app/ai/skills/catalog";
import { buildSkillDocument, parseSkillMarkdown, serializeSkillMarkdown, skillHash, SkillFormatError } from "../app/ai/skills/format";
import { exportSkillArchive, importSkillArchive } from "../app/ai/skills/store.server";
import { createZip, readZip } from "../app/lib/zip.server";
import { checkSceneCode } from "../app/ai/tools/scene-code.server";

const EXPECTED = ["character-animation", "cinematic-storytelling", "creative-collaboration", "exploration-design", "flow-authoring", "glsl-shaders", "interactive-simulation", "interactive-timeline", "journey-authoring", "library-authoring", "narration-audio-sync", "narrative-development", "performance-optimization", "production-debugging", "quality-evaluation", "scientific-discovery", "scientific-visualization", "sound-and-music", "studio-production-schema", "svg-canvas-programming", "threejs-runtime", "wisnip-product-knowledge", "wisnip-production-lessons"];

describe("agent skills format", () => {
  it("ships the built-in skills, each valid under the Agent Skills specification", () => {
    const skills = builtinSkills();
    expect([...skills.keys()].sort()).toEqual(EXPECTED);
    for (const [slug, document] of skills) {
      expect(document.frontmatter.name).toBe(slug);
      expect(document.frontmatter.description.length).toBeLessThanOrEqual(1024);
      expect(document.body.length).toBeGreaterThan(400);
    }
  });

  it("declares dependencies that exist", () => {
    const catalog = new SkillCatalog();
    for (const skill of catalog.all()) for (const dependency of skill.meta.depends) expect(catalog.get(dependency), `${skill.slug} → ${dependency}`).toBeDefined();
  });

  it("rejects invalid frontmatter precisely", () => {
    expect(() => parseSkillMarkdown("no frontmatter")).toThrow(SkillFormatError);
    expect(() => parseSkillMarkdown("---\nname: Bad Name\ndescription: x\n---\nbody")).toThrow(/lowercase/);
    expect(() => parseSkillMarkdown("---\nname: ok\n---\nbody")).toThrow(/description/);
    expect(() => buildSkillDocument("---\nname: ok\ndescription: d\n---\nbody", { "../etc/passwd": "x" })).toThrow(/path/);
    expect(() => buildSkillDocument("---\nname: ok\ndescription: d\nmetadata:\n  version: \"v2\"\n---\nbody")).toThrow(/semantic/);
  });

  it("round-trips SKILL.md and keeps a stable content hash", () => {
    const original = builtinSkills().get("glsl-shaders")!;
    const again = buildSkillDocument(serializeSkillMarkdown(original), original.files, "glsl-shaders");
    expect(skillHash(again)).toBe(skillHash(original));
  });

  it("ships reference scene code that passes the sandbox checks", () => {
    for (const [slug, file] of [["threejs-runtime", "references/scene-template.jsx"], ["glsl-shaders", "references/fullscreen-template.jsx"]]) {
      const source = builtinSkills().get(slug)!.files[file];
      expect(checkSceneCode({ language: "jsx", source })).toEqual({ ok: true });
    }
  });
});

describe("skill selection and pinning", () => {
  it("selects task-specific skills by stage and triggers, with dependencies", () => {
    const catalog = new SkillCatalog();
    const program = catalog.select({ stage: "program", text: "a glsl shader of caustics over a salt crystal" }).map((s) => s.slug);
    expect(program).toContain("glsl-shaders");
    expect(program).toContain("threejs-runtime");
    expect(program).toContain("studio-production-schema");
    const chat = catalog.select({ text: "what is the difference between a flow summary and an exploration?" }).map((s) => s.slug);
    expect(chat).toContain("wisnip-product-knowledge");
    expect(catalog.select({ stage: "narration" }).map((s) => s.slug)).toContain("narration-audio-sync");
  });

  it("respects disabled skills and approved database versions only", () => {
    const base = builtinSkills().get("threejs-runtime")!;
    const updated = serializeSkillMarkdown({ ...base, frontmatter: { ...base.frontmatter, metadata: { ...base.frontmatter.metadata, version: "1.1.0" } },
      body: base.body + "\n\nExtra rule." });
    const versions: SkillVersionRow[] = [
      { id: "v-approved", slug: "threejs-runtime", version: "1.1.0", content: { skill: updated, files: base.files }, contentHash: "x",
        origin: "ai", status: "approved", changeNote: "", createdAt: "", decidedAt: "", decisionNote: "" },
      { id: "v-pending", slug: "glsl-shaders", version: "9.0.0", content: { skill: updated.replace("threejs-runtime", "glsl-shaders"), files: {} },
        contentHash: "y", origin: "ai", status: "pending", changeNote: "", createdAt: "", decidedAt: null, decisionNote: "" },
    ];
    const catalog = new SkillCatalog([
      { slug: "threejs-runtime", enabled: true, activeVersionId: "v-approved", source: "generated" },
      { slug: "glsl-shaders", enabled: true, activeVersionId: "v-pending", source: "generated" },
      { slug: "character-animation", enabled: false, activeVersionId: null, source: "builtin" },
    ], versions);
    expect(catalog.get("threejs-runtime")!.meta.version).toBe("1.1.0");
    expect(catalog.get("glsl-shaders")!.versionId).toBeNull(); // pending versions never activate
    expect(catalog.enabled().some((s) => s.slug === "character-animation")).toBe(false);
  });

  it("pins exact skill content to a job and restores it", () => {
    const skills = new SkillCatalog().select({ stage: "program", text: "three.js" });
    const restored = restorePinned(JSON.parse(JSON.stringify(pinSkills(skills))));
    expect(restored.map((s) => [s.slug, s.meta.version])).toEqual(skills.map((s) => [s.slug, s.meta.version]));
    expect(renderSkill(restored[0])).toContain(`<skill name="${restored[0].slug}"`);
  });
});

describe("skill import and export", () => {
  it("exports a skill directory as ZIP and imports it back", () => {
    const document = builtinSkills().get("threejs-runtime")!;
    const imported = importSkillArchive(exportSkillArchive(document), "threejs-runtime.zip");
    expect(imported.slug).toBe("threejs-runtime");
    expect(Object.keys(imported.files)).toEqual(Object.keys(document.files));
  });

  it("rejects archives without a root SKILL.md and binary files", () => {
    expect(() => importSkillArchive(createZip([{ path: "x/readme.md", data: "hi" }]), "x.zip")).toThrow(/SKILL\.md/);
    const skill = "---\nname: tiny\ndescription: d\n---\nInstructions.";
    expect(() => importSkillArchive(createZip([{ path: "tiny/SKILL.md", data: skill }, { path: "tiny/assets/a.bin", data: new Uint8Array([0, 1, 2]) }]), "t.zip"))
      .toThrow(/Binary/);
  });

  it("verifies ZIP integrity", () => {
    const zip = createZip([{ path: "a.txt", data: "hello world ".repeat(50) }, { path: "b.png", data: new Uint8Array([1, 2, 3]) }]);
    expect(readZip(zip).map((e) => [e.path, e.data.length])).toEqual([["a.txt", 600], ["b.png", 3]]);
    const corrupt = Buffer.from(zip); corrupt[40] ^= 0xff;
    expect(() => readZip(corrupt)).toThrow();
  });
});
