import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PROCEDURAL_CLIPS } from "../app/character/clips";
import { EXPRESSIONS, FACE_CHANNELS, VISEMES } from "../app/character/face";
import { JOINTS } from "../app/character/joints";
import { SANDBOX_MODULES } from "../app/ai/tools/scene-code.server";
import * as characters from "../app/runtime/character/extension";
import { CharacterInstance } from "../app/runtime/character/instance";

const skill = readFileSync(new URL("../app/ai/skills/library/character-animation/SKILL.md", import.meta.url), "utf8");
const section = (title: string) => skill.slice(skill.indexOf(title), skill.indexOf("\n## ", skill.indexOf(title) + 4));

describe("character-animation skill documents only implemented APIs", () => {
  it("every instance method it names exists", () => {
    const api = section("## 4.");
    const instanceText = api.slice(api.indexOf("Instance methods"), api.indexOf("Other exports"));
    const names = [...instanceText.matchAll(/`([a-zA-Z]+)\(/g)].map((match) => match[1]);
    expect(names.length).toBeGreaterThan(20);
    for (const name of names) expect(typeof (CharacterInstance.prototype as unknown as Record<string, unknown>)[name], name).toBe("function");
    for (const getter of ["headRadius", "state"]) expect(Object.getOwnPropertyDescriptor(CharacterInstance.prototype, getter)?.get, getter).toBeTypeOf("function");
  });

  it("every module export it names exists", () => {
    const exportsText = section("## 4.").slice(section("## 4.").indexOf("Other exports"));
    const names = [...exportsText.matchAll(/`([A-Za-z_]+)`/g)].map((match) => match[1]);
    for (const name of [...names, "createCharacter"]) expect(characters, name).toHaveProperty(name);
  });

  it("its vocabulary matches the runtime", () => {
    for (const clip of Object.keys(PROCEDURAL_CLIPS)) expect(skill).toContain(clip);
    for (const channel of FACE_CHANNELS) expect(skill).toMatch(new RegExp("\\b" + channel.replace(/^(left|right)/, "") + "\\b|" + channel));
    for (const viseme of VISEMES) expect(section("## 2.")).toContain(viseme);
    for (const expression of Object.keys(EXPRESSIONS)) expect(section("## 2.")).toContain(expression);
    for (const joint of ["hips", "spine", "chest", "neck", "head"]) expect(JOINTS).toContain(joint);
    expect(SANDBOX_MODULES).toContain("@wisnip/characters");
  });
});

describe("create_character_resource tool", () => {
  it("saves a validated character and refuses invalid documents without saving", async () => {
    const { resourceTools } = await import("../app/ai/tools/content-tools.server");
    const tool = resourceTools.find((item) => item.name === "create_character_resource")!;
    expect(tool.risk).toBe("draft");
    const calls: unknown[] = [];
    const db = { rpc: async (name: string, args: { p_document: { id: string; revisionId: string } }) => {
      expect(name).toBe("studio_save_resource_v2");
      calls.push(args.p_document);
      return { data: { resourceId: args.p_document.id, revisionId: args.p_document.revisionId, deduplicated: false }, error: null };
    } };
    const ctx = { db, jobId: "job", emit: () => undefined } as never;
    const mirei = JSON.parse(readFileSync(new URL("../content/characters/mirei-hoshikawa.resource.json", import.meta.url), "utf8"));
    const input = (document: unknown) => tool.input.parse({ kind: "character", name: "Test", document });
    const ok = await tool.run(input(mirei.source.data), ctx);
    expect(ok.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect((await tool.run(input({}), ctx)).ok).toBe(false);
    expect((await tool.run({ ...input(mirei.source.data), resourceId: mirei.id }, ctx)).ok).toBe(false);
    const bad = await tool.run(input({ ...mirei.source.data, body: { ...mirei.source.data.body, height: 9 } }), ctx);
    expect(bad.ok).toBe(false);
    expect(bad.summary).toContain("source.data.body.height");
    const rig = await tool.run(input({ ...mirei.source.data, rig: { source: "model", model: "body", boneMap: {}, morphMap: {}, scale: 1 } }), ctx);
    expect(rig.ok).toBe(false);
    expect(calls).toHaveLength(1);
    const template = JSON.parse(section("## 1.").split("```json")[1].split("```")[0]);
    expect((await tool.run(input(template), ctx)).ok).toBe(true);
    const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: { document: mirei } }) };
    Object.assign(db, { from: () => query });
    const revision = await tool.run({ ...input(mirei.source.data), resourceId: mirei.id, baseRevisionId: mirei.revisionId }, ctx);
    expect(revision.ok).toBe(true);
    expect(calls[2]).toMatchObject({ id: mirei.id, parameters: mirei.parameters, tags: mirei.tags, description: mirei.description });
    expect(calls[2]).not.toMatchObject({ revisionId: mirei.revisionId });
  }, 30_000); // cold import of the AI tool modules is slow under full-suite parallel load
});
