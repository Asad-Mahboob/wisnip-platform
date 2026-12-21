// Resource and catalogue tools (Flows, Journeys, Library, subjects, topics, editions).
import { z } from "zod";
import { drafts, kinds, type Draft, type Kind } from "../../catalogue/model";
import { changeCatalogueState, publishCatalogueEntry, saveCatalogueEntry } from "../../catalogue/service.server";
import { readCatalogue } from "../../catalogue/store.server";
import { createResource, createResourceRevision, RESOURCE_KINDS, validateResource } from "../../resources";
import { listLibraryRevisions } from "../../resources/admin-library.server";
import { loadResourceDocument, saveResource } from "../../resources/service.server";
import { mutateProduction } from "./production-tools.server";
import { defineTool } from "./registry";
import { checkSceneCode } from "./scene-code.server";

const uuid = z.uuid();
const slug = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(100);
const catalogueKind = z.enum(kinds);

export const resourceTools = [
  defineTool({
    name: "search_resources", risk: "read", capability: "ai.use",
    description: "Search reusable resources (characters, environments, objects, materials, shaders, textures, audio, modules) by name and kind. Reuse before creating.",
    input: z.strictObject({ query: z.string().max(120).optional(), kind: z.enum(RESOURCE_KINDS).optional(), limit: z.int().min(1).max(100).default(30) }),
    async run(input, ctx) {
      const rows = await listLibraryRevisions(ctx.db, null, ctx.signal);
      const query = input.query?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
      const matches = rows.filter((row) => !row.archived && (!input.kind || row.kind === input.kind)
        && query.every((word) => row.name.toLowerCase().includes(word))).slice(0, input.limit);
      return { ok: true, summary: `${matches.length} resource(s) match.`, data: matches.map((row) => ({ resourceId: row.id, revisionId: row.revisionId,
        name: row.name, kind: row.kind, target: row.target, sourceType: row.sourceType, parameters: (row.parameters as { name: string }[]).map((p) => p.name) })) };
    },
  }),
  defineTool({
    name: "get_resource", risk: "read", capability: "ai.use",
    description: "Read a resource revision, including its code, parameters and dependencies.",
    input: z.strictObject({ resourceId: uuid, revisionId: uuid }),
    async run(input, ctx) {
      const parsed = validateResource(await loadResourceDocument(ctx.db, input.resourceId, input.revisionId));
      if (!parsed.success) return { ok: false, summary: "The resource revision is invalid." };
      const r = parsed.resource;
      // Character and animation documents are returned whole so they can be reviewed and revised.
      const format = r.source.type === "data" ? String((r.source.data as { format?: unknown }).format ?? "") : "";
      return { ok: true, summary: `${r.kind} "${r.name}"`, data: { ...r, source: r.source.type === "code" ? r.source
        : r.source.type === "asset" ? { type: "asset", mimeType: r.source.mimeType, byteSize: r.source.byteSize }
        : /^wisnip-(character|animation)$/.test(format) ? r.source : { type: "data" } } };
    },
  }),
  defineTool({
    name: "create_code_resource", risk: "draft", capability: "ai.use",
    description: "Create a reusable executable resource (e.g. a character rig, procedural environment, shader material or effect) as a module whose named export is a factory or component.",
    input: z.strictObject({
      name: z.string().trim().min(1).max(120), description: z.string().max(4000).default(""),
      kind: z.enum(["character", "environment", "object", "material", "shader", "module"]),
      language: z.enum(["javascript", "jsx", "typescript", "tsx"]).default("jsx"), source: z.string().min(1).max(120_000),
      entryPoint: z.string().regex(/^[A-Za-z_$][\w$]*$/).default("default"), tags: z.array(z.string().max(40)).max(20).default([]),
    }),
    async run(input, ctx) {
      const module = { language: input.language, source: input.source };
      const check = checkSceneCode(module);
      if (!check.ok && check.errors.some((e) => !e.includes("default export"))) return { ok: false, summary: "Code problems:\n" + check.errors.join("\n") };
      const resource = createResource(input.name, input.kind, { type: "code", code: module, entryPoint: input.entryPoint });
      resource.description = input.description;
      resource.tags = input.tags;
      resource.metadata = { createdBy: "ai", job: ctx.jobId };
      const parsed = validateResource(resource);
      if (!parsed.success) return { ok: false, summary: "Invalid resource: " + JSON.stringify(parsed.issues).slice(0, 500) };
      const saved = await saveResource(ctx.db, parsed.resource, true);
      ctx.emit({ type: "artifact", kind: "resource", name: input.name, summary: input.kind });
      return { ok: true, summary: `Created resource "${input.name}".`, data: saved };
    },
  }),
  defineTool({
    name: "create_character_resource", risk: "draft", capability: "ai.use",
    description: "Create (or revise, with baseRevisionId) a programmable anime character (format wisnip-character) or a reusable animation clip (format wisnip-animation) as a data resource. Load the character-animation skill first for the document format. The document is validated; productions use a character with attach_resource and either a visual whose properties direct its stage (performance, camera, lighting) or scene code importing @wisnip/characters.",
    input: z.strictObject({
      kind: z.enum(["character", "animation"]), name: z.string().trim().min(1).max(120), description: z.string().max(4000).optional(),
      dependencies: z.array(z.strictObject({ alias: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), resourceId: uuid, revisionId: uuid })).max(64).optional(),
      document: z.record(z.string(), z.any()), tags: z.array(z.string().max(40)).max(20).optional(),
      parameters: z.array(z.strictObject({ name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), label: z.string().max(80),
        type: z.enum(["color", "number"]), defaultValue: z.union([z.string(), z.number()]) })).max(32).optional(),
      resourceId: uuid.optional(), baseRevisionId: uuid.optional(),
    }),
    async run(input, ctx) {
      const { semanticResourceIssues } = await import("../../character/document");
      if (!!input.resourceId !== !!input.baseRevisionId)
        return { ok: false, summary: "Revisions require both resourceId and baseRevisionId." };
      if (input.document.format !== "wisnip-" + input.kind)
        return { ok: false, summary: "Expected source.data.format to be wisnip-" + input.kind + "." };
      const base = input.resourceId && input.baseRevisionId ? validateResource(await loadResourceDocument(ctx.db, input.resourceId, input.baseRevisionId)) : null;
      if (base && (!base.success || base.resource.kind !== input.kind)) return { ok: false, summary: "The base revision is not a resource of this kind." };
      let resource = createResource(input.name, input.kind, { type: "data", data: input.document as never });
      if (base?.success) resource = { ...createResourceRevision(base.resource), name: input.name, source: { type: "data", data: input.document as never } };
      if (input.description !== undefined) resource.description = input.description;
      if (input.tags) resource.tags = input.tags;
      if (input.dependencies) resource.dependencies = input.dependencies;
      if (input.parameters) resource.parameters = input.parameters.map((parameter) => ({ ...parameter, description: "", required: false, constraints: {} })) as never;
      resource.metadata = { ...(base?.success ? base.resource.metadata : {}), createdBy: "ai", job: ctx.jobId };
      const parsed = validateResource(resource);
      if (!parsed.success) return { ok: false, summary: "Invalid resource: " + JSON.stringify(parsed.issues).slice(0, 800) };
      const issues = semanticResourceIssues(parsed.resource);
      if (issues.length) return { ok: false, summary: "Invalid " + input.kind + " document:\n" + issues.slice(0, 12).map((issue) => `${issue.path}: ${issue.message}`).join("\n") };
      const saved = await saveResource(ctx.db, parsed.resource, !base);
      ctx.emit({ type: "artifact", kind: "resource", name: input.name, summary: input.kind });
      return { ok: true, summary: `${base ? "Revised" : "Created"} ${input.kind} "${input.name}".`, data: saved };
    },
  }),
  defineTool({
    name: "attach_resource", risk: "draft", capability: "ai.use",
    description: "Pin a resource revision to a production under an import alias so scene code can `import x from \"<alias>\"`.",
    input: z.strictObject({ productionId: uuid, resourceId: uuid, revisionId: uuid, alias: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/),
      parameters: z.record(z.string(), z.any()).default({}) }),
    async run(input, ctx) {
      const { version } = await mutateProduction(ctx, input.productionId, (p) => {
        if (p.resources.some((ref) => ref.id === input.alias && ref.resourceId !== input.resourceId)) return `Alias "${input.alias}" is taken.`;
        p.resources = [...p.resources.filter((ref) => ref.id !== input.alias),
          { id: input.alias, resourceId: input.resourceId, revisionId: input.revisionId, parameters: input.parameters }];
      });
      return { ok: true, summary: `Attached as "${input.alias}"; draft v${version}.` };
    },
  }),
  defineTool({
    name: "archive_resource", risk: "destructive", capability: "resources.manage",
    description: "Archive a resource. Referenced resources are protected by the database.",
    input: z.strictObject({ resourceId: uuid }),
    async preview(input, ctx) {
      const rows = await listLibraryRevisions(ctx.db, input.resourceId, ctx.signal);
      return { archives: rows[0]?.name ?? input.resourceId, revisions: rows.length, reversible: true };
    },
    async run(input, ctx) {
      const { error } = await ctx.db.from("resources").update({ archived_at: new Date().toISOString() }).eq("id", input.resourceId).is("archived_at", null);
      if (error) throw new Error(error.message);
      return { ok: true, summary: "Resource archived." };
    },
  }),
];

const titleOf = (draft: Draft) => draft.title;

export const catalogueTools = [
  defineTool({
    name: "list_catalogue", risk: "read", capability: "ai.use",
    description: "List catalogue entries of a kind (subject, topic, flow, journey, journey-item, library, edition) with status.",
    input: z.strictObject({ kind: catalogueKind, query: z.string().max(120).optional(), limit: z.int().min(1).max(200).default(50) }),
    async run(input, ctx) {
      const entries = await readCatalogue(ctx.db);
      const query = input.query?.toLowerCase();
      const rows = entries.filter((entry) => entry.kind === input.kind && (!query || titleOf(entry.draft).toLowerCase().includes(query) || entry.slug.includes(query)))
        .slice(0, input.limit).map((entry) => ({ id: entry.id, slug: entry.slug, title: titleOf(entry.draft), version: entry.version,
          status: entry.archived_at ? "archived" : entry.published_id ? "published" : "draft", parentId: entry.parent_id,
          subject: "subject" in entry.draft ? entry.draft.subject : undefined, topic: "topic" in entry.draft ? entry.draft.topic : undefined }));
      return { ok: true, summary: `${rows.length} ${input.kind} entr${rows.length === 1 ? "y" : "ies"}.`, data: rows };
    },
  }),
  defineTool({
    name: "get_catalogue_entry", risk: "read", capability: "ai.use",
    description: "Read one catalogue entry's full draft.",
    input: z.strictObject({ id: uuid }),
    async run(input, ctx) {
      const entry = (await readCatalogue(ctx.db)).find((row) => row.id === input.id);
      return entry ? { ok: true, summary: `${entry.kind} "${titleOf(entry.draft)}" v${entry.version}`, data: entry } : { ok: false, summary: "Entry not found." };
    },
  }),
  defineTool({
    name: "save_catalogue_draft", risk: "draft", capability: "ai.use",
    description: "Create or update a catalogue draft. `draft` must match the kind's schema (e.g. flow: title, description, subject, topic, artwork, summary, exploration; " +
      "summary/exploration are {productionId, revisionId} links to published productions or null). Updating requires the current version.",
    input: z.strictObject({ kind: catalogueKind.exclude(["settings"]), id: uuid.optional(), version: z.int().min(1).optional(), slug,
      parentId: uuid.nullable().default(null), position: z.int().min(0).max(1_000_000).default(0), draft: z.record(z.string(), z.any()) }),
    async run(input, ctx) {
      if (input.id && !input.version) return { ok: false, summary: "Pass the entry's current version to update it." };
      const draft = drafts[input.kind as Kind].safeParse(input.draft);
      if (!draft.success) return { ok: false, summary: "Invalid draft: " + draft.error.issues.slice(0, 8).map((i) => `${i.path.join(".")} ${i.message}`).join("; ") };
      const saved = await saveCatalogueEntry(ctx.db, { kind: input.kind as Kind, draft: draft.data, slug: input.slug, parent_id: input.parentId, position: input.position },
        input.id ? { id: input.id, version: input.version! } : undefined);
      ctx.emit({ type: "artifact", kind: input.kind, name: draft.data.title, summary: input.id ? "Updated draft" : "Created draft" });
      return { ok: true, summary: `${input.id ? "Updated" : "Created"} ${input.kind} draft "${draft.data.title}".`, data: { id: saved.id } };
    },
  }),
  defineTool({
    name: "publish_catalogue_entry", risk: "sensitive", capability: "content.publish", scope: "publication",
    description: "Publish a catalogue entry after validating its relationships, production pins and assets.",
    input: z.strictObject({ id: uuid }),
    async preview(input, ctx) {
      const entry = (await readCatalogue(ctx.db)).find((row) => row.id === input.id);
      return entry ? { kind: entry.kind, title: titleOf(entry.draft), slug: entry.slug, version: entry.version, replacesPublication: entry.published_id } : { missing: input.id };
    },
    async run(input, ctx) {
      await publishCatalogueEntry(ctx.db, input.id);
      return { ok: true, summary: "Published." };
    },
  }),
  defineTool({
    name: "archive_catalogue_entry", risk: "destructive", capability: "ai.use",
    description: "Archive a catalogue entry (also unpublishes it). Referenced entries are protected.",
    input: z.strictObject({ id: uuid }),
    async preview(input, ctx) {
      const entry = (await readCatalogue(ctx.db)).find((row) => row.id === input.id);
      return entry ? { kind: entry.kind, title: titleOf(entry.draft), published: !!entry.published_id, reversible: true } : { missing: input.id };
    },
    async run(input, ctx) {
      await changeCatalogueState(ctx.db, input.id, "archive");
      return { ok: true, summary: "Archived." };
    },
  }),
];
