// Skills and Creative Standards tools. The AI can discover and load skills, read reference files,
// search approved creative references and *propose* new skill versions or references. It can never
// approve, activate, enable or disable anything: those are human decisions in the administration UI.
import { z } from "zod";
import { renderSkill } from "../skills/catalog";
import { SkillFormatError } from "../skills/format";
import { loadSkillCatalog, proposeSkillVersion, recordSkillUsage } from "../skills/store.server";
import { proposeReference, searchReferences, getReference } from "../creative/references.server";
import { defineTool } from "./registry";

const slug = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(64);

export const skillTools = [
  defineTool({
    name: "list_skills", risk: "read", capability: "ai.use",
    description: "List available Agent Skills (specialized, versioned expertise) with descriptions, versions, stages and whether they are enabled. Optionally rank them for a task.",
    input: z.strictObject({ task: z.string().max(2000).optional() }),
    async run(input, ctx) {
      const catalog = await loadSkillCatalog(ctx.db);
      const ranked = input.task ? catalog.select({ text: input.task, limit: 6 }).map((s) => s.slug) : [];
      return { ok: true, summary: `${catalog.enabled().length} enabled skill(s)` + (ranked.length ? `; most relevant: ${ranked.join(", ")}.` : "."),
        data: catalog.all().map((skill) => ({ slug: skill.slug, version: skill.meta.version, enabled: skill.enabled, source: skill.source,
          description: skill.document.frontmatter.description, stages: skill.meta.stages, files: Object.keys(skill.document.files) })) };
    },
  }),
  defineTool({
    name: "load_skill", risk: "read", capability: "ai.use",
    description: "Load a skill's full instructions (and list its reference files) into this conversation.",
    input: z.strictObject({ slug }),
    async run(input, ctx) {
      const skill = (await loadSkillCatalog(ctx.db)).get(input.slug);
      if (!skill) return { ok: false, summary: `No skill "${input.slug}".` };
      if (!skill.enabled) return { ok: false, summary: `Skill "${input.slug}" is disabled by an administrator.` };
      void recordSkillUsage(ctx.db, ctx.jobId, [skill], "tool.load_skill");
      return { ok: true, summary: `Loaded ${skill.slug} v${skill.meta.version}.`, data: { instructions: renderSkill(skill) } };
    },
  }),
  defineTool({
    name: "read_skill_file", risk: "read", capability: "ai.use",
    description: "Read one reference, example, script or asset file of a skill (e.g. a verified scene template). Scripts are returned as text and never executed.",
    input: z.strictObject({ slug, path: z.string().max(200) }),
    async run(input, ctx) {
      const skill = (await loadSkillCatalog(ctx.db)).get(input.slug);
      const content = skill?.enabled ? skill.document.files[input.path] : undefined;
      if (content === undefined) return { ok: false, summary: `File not found. Files: ${skill ? Object.keys(skill.document.files).join(", ") || "none" : "unknown skill"}` };
      return { ok: true, summary: `${input.slug}/${input.path} (${content.length} characters).`, data: { content } };
    },
  }),
  defineTool({
    name: "propose_skill_update", risk: "draft", capability: "ai.agent",
    description: "Propose a new version of a skill (complete SKILL.md with a higher metadata.version, plus changed files) based on observed failures or successful corrections. " +
      "It is stored as PENDING and has no effect until an administrator reviews, approves and activates it.",
    input: z.strictObject({ slug, skill: z.string().min(50).max(60_000), files: z.record(z.string().max(200), z.string().max(200_000)).optional(),
      changeNote: z.string().min(10).max(4000).describe("What changed and the evidence (job ids, failures, before/after) that motivates it.") }),
    async run(input, ctx) {
      const current = (await loadSkillCatalog(ctx.db)).get(input.slug);
      try {
        const files = { ...(current?.document.files ?? {}), ...(input.files ?? {}) };
        const proposal = await proposeSkillVersion(ctx.db, { skill: input.skill, files, origin: "ai", changeNote: `AI job ${ctx.jobId}: ${input.changeNote}` }, input.slug);
        return { ok: true, summary: proposal.duplicate ? `Identical content already exists as ${proposal.slug} v${proposal.version} (${proposal.status}).`
          : `Proposed ${proposal.slug} v${proposal.version}; pending human review in AI administration › Skills.`, data: proposal };
      } catch (error) {
        if (error instanceof SkillFormatError) return { ok: false, summary: error.message };
        throw error;
      }
    },
  }),
];

const kind = z.enum(["production", "scene", "resource", "frames", "direction", "pattern", "convention", "feedback", "correction"]);

export const creativeTools = [
  defineTool({
    name: "search_creative_references", risk: "read", capability: "ai.use",
    description: "Search the Creative Standards registry for human-approved reference productions, scenes, patterns, conventions and corrections relevant to a task " +
      "(subject, style, technique). Approved standards are verified; candidates are unverified and must not be treated as standards.",
    input: z.strictObject({ query: z.string().max(300).default(""), kind: kind.optional(), subjects: z.array(z.string().max(60)).max(10).optional(),
      styles: z.array(z.string().max(60)).max(10).optional(), techniques: z.array(z.string().max(60)).max(10).optional(),
      status: z.enum(["approved", "candidate", "rejected"]).default("approved"), limit: z.int().min(1).max(20).default(6) }),
    async run(input, ctx) {
      const rows = await searchReferences(ctx.db, input);
      return { ok: true, summary: `${rows.length} ${input.status} reference(s).`, data: rows };
    },
  }),
  defineTool({
    name: "get_creative_reference", risk: "read", capability: "ai.use",
    description: "Read one creative reference in full: code, production excerpts, direction notes, human feedback, rejection reasons, metrics.",
    input: z.strictObject({ id: z.uuid() }),
    async run(input, ctx) {
      const row = await getReference(ctx.db, input.id);
      return row ? { ok: true, summary: `${row.status} ${row.kind}: ${row.title}`, data: row } : { ok: false, summary: "Reference not found." };
    },
  }),
  defineTool({
    name: "propose_creative_reference", risk: "draft", capability: "ai.agent",
    description: "Propose a production, scene, resource, pattern, correction (before/after) or convention as a CANDIDATE for the Creative Standards registry. " +
      "Candidates are unverified until an administrator approves them. Use only for work with verified evidence (rendered frames, evaluation).",
    input: z.strictObject({ kind, title: z.string().min(3).max(200), summary: z.string().max(4000).default(""),
      subjects: z.array(z.string().max(60)).max(20).default([]), styles: z.array(z.string().max(60)).max(20).default([]),
      techniques: z.array(z.string().max(60)).max(20).default([]), productionId: z.uuid().optional(), revisionId: z.uuid().optional(),
      sceneId: z.string().max(100).optional(), resourceId: z.uuid().optional(), content: z.record(z.string(), z.any()).default({}),
      evaluation: z.record(z.string(), z.any()).default({}), metrics: z.record(z.string(), z.any()).default({}) }),
    async run(input, ctx) {
      const id = await proposeReference(ctx.db, { ...input, origin: "ai", content: { ...input.content, proposedByJob: ctx.jobId } });
      return { ok: true, summary: `Proposed candidate reference ${id}; it is not a standard until an administrator approves it.`, data: { id } };
    },
  }),
];
