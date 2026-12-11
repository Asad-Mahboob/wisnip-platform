// Creative project memory tools. The AI keeps its own working memory of a creative collaboration —
// proposals, open questions, linked productions, scene progress, Library concepts, feedback and
// validation — attached to the conversation, and retrieves it on demand instead of re-reading the
// whole transcript. Memory writes never touch content (risk "memory"), so they are available in a
// discussion. Approving a decision is different: it records a human decision, and the server only
// allows it when the human's own message in this turn approved something (or delegated decisions).
import { z } from "zod";
import { readCatalogue } from "../../catalogue/store.server";
import { loadWorkingProduction } from "../../production/service.server";
import { addProposals, addQuestions, approveEntries, emptyProject, LIBRARY_STATUSES, PROJECT_FORMATS, projectBrief, proposalInput,
  ProjectRuleError, rejectProposals, resolveQuestions, SCENE_STATUSES, trimLogs, upsertLibrary, upsertScenes, type ProjectState } from "../creative/project";
import { ProjectConflict } from "../persistence/store";
import { defineTool, type ToolContext } from "./registry";

const uuid = z.uuid();
const entryId = z.string().regex(/^[dq]\d{1,4}$/, "an id like d3 or q2");

async function currentProjectId(ctx: ToolContext, explicit?: string) {
  if (explicit) return explicit;
  if (!ctx.conversationId) return null;
  return (await ctx.store.getConversation(ctx.conversationId))?.projectId ?? null;
}

/** Load, change and save with one retry on a concurrent write. */
async function mutateProject(ctx: ToolContext, projectId: string, change: (state: ProjectState) => ProjectState | Promise<ProjectState>,
  meta?: { title?: string; format?: typeof PROJECT_FORMATS[number] }) {
  for (let attempt = 0; ; attempt++) {
    const row = await ctx.store.getProject(projectId);
    if (!row) throw new ProjectRuleError("Creative project not found.");
    const state = await change(structuredClone(row.state));
    try { return await ctx.store.saveProject(projectId, row.version, { ...meta, state: trimLogs(state) }); }
    catch (error) { if (!(error instanceof ProjectConflict) || attempt >= 1) throw error; }
  }
}

/** Links a production the assistant just created to the conversation's creative project, so later turns
 *  find it from memory instead of searching (or creating a duplicate). Best-effort: never fails the creation. */
export async function linkCreatedProduction(ctx: ToolContext, production: { id: string; title: string; settings: { mode: string } }) {
  try {
    const projectId = await currentProjectId(ctx);
    if (!projectId) return;
    await mutateProject(ctx, projectId, (state) => {
      if (!state.productions.some((p) => p.productionId === production.id))
        state.productions.push({ productionId: production.id, role: production.settings.mode === "interactive" ? "exploration" : "summary", title: production.title });
      return state;
    });
  } catch { /* memory is an aid; the production exists regardless */ }
}

const proposalList = z.array(proposalInput).max(12);

export const projectTools = [
  defineTool({
    name: "get_creative_project", risk: "read", capability: "ai.use",
    description: "Read the creative project memory attached to this conversation (or a given project): every proposal and approved decision in full, " +
      "open questions, linked productions, scene progress, Library concepts, human feedback and validation results.",
    input: z.strictObject({ projectId: uuid.optional(), area: z.string().max(40).optional().describe("Only entries of this area") }),
    async run(input, ctx) {
      const id = await currentProjectId(ctx, input.projectId);
      if (!id) return { ok: true, summary: "No creative project is attached to this conversation.", data: null };
      const row = await ctx.store.getProject(id);
      if (!row) return { ok: false, summary: "Creative project not found." };
      const state = input.area ? { ...row.state, entries: row.state.entries.filter((e) => e.area === input.area) } : row.state;
      return { ok: true, summary: `Project "${row.title}" v${row.version}: ${row.state.entries.filter((e) => e.status === "approved").length} approved, ` +
        `${row.state.entries.filter((e) => e.status === "proposed").length} proposed.`, data: { id: row.id, title: row.title, format: row.format, version: row.version, state } };
    },
  }),
  defineTool({
    name: "list_creative_projects", risk: "read", capability: "ai.use",
    description: "List your creative projects (e.g. to continue a Journey started in another conversation).",
    input: z.strictObject({ query: z.string().max(120).optional() }),
    async run(input, ctx) {
      const query = input.query?.toLowerCase();
      const rows = (await ctx.store.listProjects(60)).filter((p) => !query || p.title.toLowerCase().includes(query) || (p.state.topic ?? "").toLowerCase().includes(query));
      return { ok: true, summary: `${rows.length} project(s).`, data: rows.map((p) => ({ id: p.id, title: p.title, format: p.format, topic: p.state.topic,
        approved: p.state.entries.filter((e) => e.status === "approved").length, productions: p.state.productions.length, updatedAt: p.updatedAt })) };
    },
  }),
  defineTool({
    name: "start_creative_project", risk: "memory", capability: "ai.use",
    description: "Start creative project memory for this conversation once a collaboration becomes a creative project (a Flow, Journey, Library entry or several). " +
      "Record initial proposals at the same time if useful. Not needed for one-off questions.",
    input: z.strictObject({ title: z.string().trim().min(2).max(200), format: z.enum(PROJECT_FORMATS).default("undecided"),
      topic: z.string().max(200).optional(), subject: z.string().max(120).optional(), summary: z.string().max(2000).default(""), proposals: proposalList.default([]) }),
    async run(input, ctx) {
      if (!ctx.conversationId) return { ok: false, summary: "Creative projects belong to a conversation; none is active." };
      const now = new Date().toISOString();
      const base = { ...emptyProject(input.summary), topic: input.topic, subject: input.subject };
      const { state, ids } = addProposals(base, input.proposals, now);
      const row = await ctx.store.createProject({ title: input.title, format: input.format, state });
      await ctx.store.attachProject(ctx.conversationId, row.id);
      ctx.emit({ type: "artifact", kind: "creative-project", name: row.title, summary: "Creative project started" });
      return { ok: true, summary: `Started creative project "${row.title}"${ids.length ? ` with proposals ${ids.join(", ")}` : ""}.`, data: { projectId: row.id, proposals: ids } };
    },
  }),
  defineTool({
    name: "attach_creative_project", risk: "memory", capability: "ai.use",
    description: "Attach an existing creative project to this conversation to continue it (find it with list_creative_projects).",
    input: z.strictObject({ projectId: uuid }),
    async run(input, ctx) {
      if (!ctx.conversationId) return { ok: false, summary: "No conversation is active." };
      const row = await ctx.store.getProject(input.projectId);
      if (!row) return { ok: false, summary: "Creative project not found." };
      await ctx.store.attachProject(ctx.conversationId, row.id);
      return { ok: true, summary: `Continuing "${row.title}".`, data: { brief: projectBrief(row, row.state) } };
    },
  }),
  defineTool({
    name: "record_creative_work", risk: "memory", capability: "ai.use",
    description: "Update the creative project memory in one call: add proposals (storylines, directions, scientific foundations with sources, Exploration designs; " +
      "a revision of an approved decision is a NEW proposal with supersedes), withdraw proposals, add or resolve open questions, link productions you created " +
      "or that the human named, record scene progress, Library concepts (candidate → reuse/create → created/linked), human feedback worth remembering and validation results. " +
      "Proposals are not decisions: approval comes only from the human.",
    input: z.strictObject({
      proposals: proposalList.optional(),
      withdraw: z.array(z.strictObject({ id: entryId, reason: z.string().max(600) })).max(12).optional(),
      questions: z.array(z.string().trim().min(3).max(600)).max(10).optional(),
      resolve: z.array(z.strictObject({ id: entryId, resolution: z.string().max(600) })).max(10).optional(),
      productions: z.array(z.strictObject({ productionId: uuid, role: z.enum(["summary", "exploration", "journey", "episode", "library", "other"]),
        title: z.string().max(200).optional() })).max(10).optional(),
      scenes: z.array(z.strictObject({ productionId: uuid, sceneId: z.string().max(100).optional(), name: z.string().max(160), status: z.enum(SCENE_STATUSES),
        note: z.string().max(600).optional() })).max(40).optional(),
      library: z.array(z.strictObject({ concept: z.string().trim().min(2).max(160), status: z.enum(LIBRARY_STATUSES), entryId: uuid.optional(),
        exposedIn: z.string().max(200).optional().describe("Where the learner meets it (scene, subtitle, Exploration control)"), note: z.string().max(400).optional() })).max(40).optional(),
      feedback: z.array(z.string().trim().min(3).max(800)).max(5).optional(),
      validation: z.array(z.strictObject({ productionId: uuid.optional(), summary: z.string().max(1500) })).max(5).optional(),
      summary: z.string().max(2000).optional(), topic: z.string().max(200).optional(), subject: z.string().max(120).optional(),
      format: z.enum(PROJECT_FORMATS).optional(), title: z.string().trim().min(2).max(200).optional(),
    }),
    async run(input, ctx) {
      const projectId = await currentProjectId(ctx);
      if (!projectId) return { ok: false, summary: "No creative project is attached to this conversation. Call start_creative_project first." };
      // Identifiers are verified, never trusted: a fabricated id must not enter the memory.
      const titles = new Map<string, string>();
      for (const id of new Set([...(input.productions ?? []).map((p) => p.productionId), ...(input.scenes ?? []).map((s) => s.productionId),
        ...(input.validation ?? []).flatMap((v) => v.productionId ? [v.productionId] : [])])) {
        const working = await loadWorkingProduction(ctx.db, id).catch(() => null);
        if (!working) return { ok: false, summary: `Production ${id} does not exist or is not accessible; nothing was recorded.` };
        titles.set(id, working.production.title);
      }
      const libraryIds = (input.library ?? []).flatMap((l) => l.entryId ? [l.entryId] : []);
      if (libraryIds.length) {
        const known = new Set((await readCatalogue(ctx.db, "library")).map((entry) => entry.id));
        const missing = libraryIds.filter((id) => !known.has(id));
        if (missing.length) return { ok: false, summary: `Library entr${missing.length === 1 ? "y" : "ies"} ${missing.join(", ")} not found; nothing was recorded. Use search_library to find real ids.` };
      }
      const now = new Date().toISOString();
      let added: string[] = [], asked: string[] = [];
      const row = await mutateProject(ctx, projectId, (state) => {
        let next = state;
        if (input.proposals?.length) { const result = addProposals(next, input.proposals, now); next = result.state; added = result.ids; }
        if (input.withdraw?.length) next = rejectProposals(next, input.withdraw, now);
        if (input.questions?.length) { const result = addQuestions(next, input.questions); next = result.state; asked = result.ids; }
        if (input.resolve?.length) next = resolveQuestions(next, input.resolve);
        for (const p of input.productions ?? []) {
          next.productions = next.productions.filter((x) => x.productionId !== p.productionId);
          next.productions.push({ productionId: p.productionId, role: p.role, title: p.title ?? titles.get(p.productionId) ?? "" });
        }
        if (input.scenes?.length) next = upsertScenes(next, input.scenes, now);
        if (input.library?.length) next = upsertLibrary(next, input.library);
        for (const text of input.feedback ?? []) next.feedback.push({ at: now, text });
        for (const v of input.validation ?? []) next.validation.push({ at: now, ...v });
        if (input.summary !== undefined) next.summary = input.summary;
        if (input.topic !== undefined) next.topic = input.topic;
        if (input.subject !== undefined) next.subject = input.subject;
        return next;
      }, { title: input.title, format: input.format });
      const parts = [added.length && `proposals ${added.join(", ")}`, asked.length && `questions ${asked.join(", ")}`,
        input.scenes?.length && `${input.scenes.length} scene update(s)`, input.library?.length && `${input.library.length} Library concept(s)`,
        input.productions?.length && `${input.productions.length} production link(s)`].filter(Boolean);
      return { ok: true, summary: `Recorded ${parts.join(", ") || "changes"} (memory v${row.version}).`, data: { proposals: added, questions: asked, version: row.version } };
    },
  }),
  defineTool({
    name: "record_human_decisions", risk: "memory", capability: "ai.use",
    description: "Mark proposals as approved decisions after the administrator approved them in their latest message (e.g. \"I like the second storyline\", " +
      "\"approved\", \"go with that\") or delegated the decision to you. Pass the ids they approved. Refused when their message did not approve anything.",
    input: z.strictObject({ ids: z.array(entryId).min(1).max(12) }),
    async run(input, ctx) {
      const turn = ctx.turn;
      if (!turn || !(turn.authority.approve || turn.authority.delegate))
        return { ok: false, summary: "Not recorded: the administrator's latest message does not approve anything. Present the proposal and ask for their decision; " +
          "never mark your own proposals as approved." };
      const projectId = await currentProjectId(ctx);
      if (!projectId) return { ok: false, summary: "No creative project is attached to this conversation." };
      const by = turn.authority.approve && !turn.authority.delegate ? "human" : "delegated";
      const evidence = turn.humanText.replace(/\s+/g, " ").trim().slice(0, 400);
      let outcome: ReturnType<typeof approveEntries> | null = null;
      const row = await mutateProject(ctx, projectId, (state) => { outcome = approveEntries(state, input.ids, { by, evidence }, new Date().toISOString()); return outcome.state; });
      const { approved, flagged } = outcome!;
      await ctx.store.audit({ action: "ai.creative.approved", targetType: "ai-creative-project", targetId: projectId,
        summary: `Recorded ${approved.length} approved decision(s) (${by})`, changes: { ids: input.ids, evidence }, jobId: ctx.jobId }).catch(() => {});
      return { ok: true, summary: `Approved ${approved.map((e) => `${e.id} “${e.title}”`).join(", ") || "nothing new"} on the strength of: “${evidence.slice(0, 160)}”.` +
        (flagged.length ? ` Flagged for review because a decision they rely on changed: ${flagged.map((e) => `${e.id} “${e.title}”`).join(", ")}.` : ""),
        data: { version: row.version, approved: approved.map((e) => e.id), needsReview: flagged.map((e) => e.id) } };
    },
  }),
  defineTool({
    name: "search_library", risk: "read", capability: "ai.use",
    description: "Search existing Library entries for one or more concepts by title, slug, alias and definition, before proposing or creating any entry, " +
      "so existing entries are reused and duplicates under different names are avoided. Returns real entry ids.",
    input: z.strictObject({ concepts: z.array(z.string().trim().min(2).max(120)).min(1).max(30) }),
    async run(input, ctx) {
      const entries = (await readCatalogue(ctx.db, "library")).filter((entry) => entry.kind === "library" && !entry.archived_at);
      const norm = (text: string) => text.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
      const stem = (word: string) => word.replace(/(ies|es|s)$/, "");
      const results = input.concepts.map((concept) => {
        const words = norm(concept).split(" ").filter((w) => w.length > 2).map(stem);
        const matches = entries.map((entry) => {
          const draft = entry.draft as { title?: string; aliases?: string[]; definition?: string; entryType?: string };
          const names = [draft.title ?? "", entry.slug.replace(/-/g, " "), ...(draft.aliases ?? [])].map(norm);
          const exact = names.includes(norm(concept));
          const nameHits = words.filter((w) => names.some((n) => n.split(" ").map(stem).includes(w))).length;
          const definitionHits = words.filter((w) => norm(draft.definition ?? "").includes(w)).length;
          const score = (exact ? 10 : 0) + nameHits * 2 + Math.min(definitionHits, 3) * 0.5;
          return { id: entry.id, title: draft.title ?? entry.slug, aliases: (draft.aliases ?? []).slice(0, 8), type: draft.entryType,
            status: entry.published_id ? "published" : "draft", exact, score };
        }).filter((m) => m.score >= (words.length > 1 ? 2 : 1.5)).sort((a, b) => b.score - a.score).slice(0, 4);
        return { concept, matches: matches.map(({ score: _score, ...m }) => m) };
      });
      const found = results.filter((r) => r.matches.length).length;
      return { ok: true, summary: `${found} of ${results.length} concept(s) have possible existing entries (${entries.length} Library entries searched).`, data: results };
    },
  }),
];
