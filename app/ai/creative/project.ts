// Creative project memory: the structured context a long creative collaboration needs and a chat
// transcript cannot hold reliably — what was proposed, what the human approved, open questions,
// linked productions, scene progress, Library concepts, feedback and validation results.
//
// Rules that keep it trustworthy:
//  • The AI records proposals freely; only the human's approval (detected by the server in their own
//    message, or explicit delegation) turns a proposal into an approved decision.
//  • Approved decisions are never edited. A revision is a new proposal that supersedes the old one;
//    when it is approved, the old decision becomes superseded and decisions that depended on it are
//    flagged for review, so downstream work is revisited instead of silently drifting.
//  • Context injected into the model is a bounded summary; full detail is retrieved on demand.
// Pure and client-safe: persistence lives in the AI store, tools in project-tools.server.ts.
import { z } from "zod";

export const PROJECT_AREAS = ["science", "topic", "narrative", "art-direction", "sound", "exploration", "journey", "library", "production", "other"] as const;
export type ProjectArea = typeof PROJECT_AREAS[number];
export const PROJECT_FORMATS = ["undecided", "flow", "journey", "library", "mixed"] as const;
export type ProjectFormat = typeof PROJECT_FORMATS[number];
export const SCENE_STATUSES = ["planned", "implemented", "rendered", "reviewed", "approved", "needs-revision"] as const;
export const LIBRARY_STATUSES = ["candidate", "reuse", "create", "created", "linked", "rejected"] as const;

export type ProjectEntry = {
  id: string;
  area: ProjectArea;
  title: string;
  content: string;
  status: "proposed" | "approved" | "superseded" | "rejected";
  origin: "ai" | "human";
  createdAt: string;
  decidedAt?: string;
  /** Who approved it and the human's own words that did so. */
  decision?: { by: "human" | "delegated"; evidence: string };
  /** The approved decision this proposal would replace. */
  supersedes?: string;
  /** Decisions this one builds on (flagged for review when one of them is superseded). */
  dependsOn?: string[];
  /** Set when a decision it depends on was superseded. */
  needsReview?: string;
  rejection?: string;
};

export type ProjectState = {
  summary: string;
  topic?: string;
  subject?: string;
  entries: ProjectEntry[];
  questions: { id: string; text: string; status: "open" | "resolved"; resolution?: string }[];
  productions: { productionId: string; role: string; title: string }[];
  scenes: { productionId: string; sceneId?: string; name: string; status: typeof SCENE_STATUSES[number]; note?: string; updatedAt: string }[];
  library: { concept: string; status: typeof LIBRARY_STATUSES[number]; entryId?: string; exposedIn?: string; note?: string }[];
  feedback: { at: string; text: string }[];
  validation: { at: string; productionId?: string; summary: string }[];
};

export type ProjectRow = { id: string; title: string; format: ProjectFormat; state: ProjectState; version: number; createdAt: string; updatedAt: string };

export const emptyProject = (summary = ""): ProjectState =>
  ({ summary, entries: [], questions: [], productions: [], scenes: [], library: [], feedback: [], validation: [] });

/** Tolerant reading of stored state: unknown or malformed parts are dropped rather than failing the conversation. */
export function readProject(value: unknown): ProjectState {
  const base = emptyProject();
  if (!value || typeof value !== "object") return base;
  const v = value as Partial<ProjectState>;
  const list = <T>(x: unknown): T[] => Array.isArray(x) ? x as T[] : [];
  return { ...base, summary: typeof v.summary === "string" ? v.summary : "", topic: v.topic, subject: v.subject,
    entries: list<ProjectEntry>(v.entries).filter((e) => e && typeof e.id === "string" && typeof e.title === "string"),
    questions: list(v.questions), productions: list(v.productions), scenes: list(v.scenes), library: list(v.library),
    feedback: list(v.feedback), validation: list(v.validation) };
}

export const proposalInput = z.strictObject({
  area: z.enum(PROJECT_AREAS),
  title: z.string().trim().min(2).max(160),
  content: z.string().trim().min(2).max(6000).describe("The substance: the storyline, the direction, the facts and sources, the design. Specific enough to build from."),
  supersedes: z.string().max(12).optional().describe("Id of an approved decision this proposal would replace"),
  dependsOn: z.array(z.string().max(12)).max(10).optional().describe("Ids of decisions this builds on"),
  origin: z.enum(["ai", "human"]).default("ai").describe("human when recording an idea the administrator proposed"),
});
export type ProposalInput = z.infer<typeof proposalInput>;

const LIMITS = { entries: 300, questions: 80, scenes: 300, library: 300, feedback: 100, validation: 60 };

function nextId(state: ProjectState, prefix: "d" | "q") {
  const used = new Set([...state.entries.map((e) => e.id), ...state.questions.map((q) => q.id)]);
  let n = (prefix === "d" ? state.entries.length : state.questions.length) + 1;
  while (used.has(prefix + n)) n++;
  return prefix + n;
}

export class ProjectRuleError extends Error { constructor(message: string) { super(message); this.name = "ProjectRuleError"; } }

export function addProposals(state: ProjectState, inputs: ProposalInput[], now: string): { state: ProjectState; ids: string[] } {
  const next = structuredClone(state);
  const ids: string[] = [];
  for (const input of inputs) {
    if (input.supersedes) {
      const target = next.entries.find((e) => e.id === input.supersedes);
      if (!target) throw new ProjectRuleError(`Cannot supersede "${input.supersedes}": no such decision.`);
      if (target.status !== "approved") throw new ProjectRuleError(`"${input.supersedes}" is ${target.status}; only an approved decision can be superseded. Revise the proposal by adding a new one.`);
    }
    for (const dep of input.dependsOn ?? []) if (!next.entries.some((e) => e.id === dep)) throw new ProjectRuleError(`Unknown dependency "${dep}".`);
    const id = nextId(next, "d");
    next.entries.push({ id, area: input.area, title: input.title, content: input.content, status: "proposed", origin: input.origin ?? "ai",
      createdAt: now, ...(input.supersedes ? { supersedes: input.supersedes } : {}), ...(input.dependsOn?.length ? { dependsOn: input.dependsOn } : {}) });
    ids.push(id);
  }
  if (next.entries.length > LIMITS.entries) next.entries = keepNewest(next.entries, LIMITS.entries);
  return { state: next, ids };
}

/** Old superseded/rejected entries go first when the memory is full; approved decisions are kept. */
function keepNewest(entries: ProjectEntry[], max: number) {
  const removable = entries.filter((e) => e.status === "superseded" || e.status === "rejected");
  const drop = new Set(removable.slice(0, Math.max(0, entries.length - max)).map((e) => e.id));
  return entries.filter((e) => !drop.has(e.id)).slice(-max);
}

/**
 * Approves proposals. The caller has established that the human approved in their own words (or
 * delegated). Returns the decisions now flagged for review because something they depend on changed.
 */
export function approveEntries(state: ProjectState, ids: string[], decision: { by: "human" | "delegated"; evidence: string }, now: string) {
  const next = structuredClone(state);
  const approved: ProjectEntry[] = [];
  const flagged: ProjectEntry[] = [];
  for (const id of ids) {
    const entry = next.entries.find((e) => e.id === id);
    if (!entry) throw new ProjectRuleError(`No proposal "${id}".`);
    if (entry.status === "approved") continue;
    if (entry.status !== "proposed") throw new ProjectRuleError(`"${id}" is ${entry.status} and cannot be approved; record a new proposal instead.`);
    entry.status = "approved"; entry.decidedAt = now; entry.decision = { by: decision.by, evidence: decision.evidence.slice(0, 400) };
    delete entry.needsReview;
    approved.push(entry);
    if (entry.supersedes) {
      const old = next.entries.find((e) => e.id === entry.supersedes);
      if (old && old.status === "approved") {
        old.status = "superseded"; old.decidedAt = now;
        for (const dependent of next.entries) {
          if (dependent.status === "approved" && dependent.dependsOn?.includes(old.id) && dependent.id !== entry.id) {
            dependent.needsReview = `depends on "${old.title}" (${old.id}), superseded by ${entry.id}`;
            flagged.push(dependent);
          }
        }
      }
    }
  }
  return { state: next, approved, flagged };
}

export function rejectProposals(state: ProjectState, items: { id: string; reason: string }[], now: string) {
  const next = structuredClone(state);
  for (const item of items) {
    const entry = next.entries.find((e) => e.id === item.id);
    if (!entry) throw new ProjectRuleError(`No proposal "${item.id}".`);
    if (entry.status !== "proposed") throw new ProjectRuleError(`"${item.id}" is ${entry.status}; only open proposals can be withdrawn or rejected.`);
    entry.status = "rejected"; entry.rejection = item.reason.slice(0, 600); entry.decidedAt = now;
  }
  return next;
}

export function addQuestions(state: ProjectState, texts: string[]): { state: ProjectState; ids: string[] } {
  const next = structuredClone(state);
  const ids = texts.map((text) => { const id = nextId(next, "q"); next.questions.push({ id, text: text.slice(0, 600), status: "open" }); return id; });
  next.questions = next.questions.slice(-LIMITS.questions);
  return { state: next, ids };
}

export function resolveQuestions(state: ProjectState, items: { id: string; resolution: string }[]) {
  const next = structuredClone(state);
  for (const item of items) {
    const question = next.questions.find((q) => q.id === item.id);
    if (!question) throw new ProjectRuleError(`No question "${item.id}".`);
    question.status = "resolved"; question.resolution = item.resolution.slice(0, 600);
  }
  return next;
}

export function upsertScenes(state: ProjectState, scenes: Omit<ProjectState["scenes"][number], "updatedAt">[], now: string) {
  const next = structuredClone(state);
  for (const scene of scenes) {
    const index = next.scenes.findIndex((s) => s.productionId === scene.productionId && (scene.sceneId ? s.sceneId === scene.sceneId : s.name === scene.name));
    const row = { ...scene, updatedAt: now };
    if (index >= 0) next.scenes[index] = { ...next.scenes[index], ...row }; else next.scenes.push(row);
  }
  next.scenes = next.scenes.slice(-LIMITS.scenes);
  return next;
}

export function upsertLibrary(state: ProjectState, items: ProjectState["library"]) {
  const next = structuredClone(state);
  for (const item of items) {
    const key = item.concept.trim().toLowerCase();
    const index = next.library.findIndex((l) => l.concept.trim().toLowerCase() === key);
    if (index >= 0) next.library[index] = { ...next.library[index], ...item }; else next.library.push(item);
  }
  next.library = next.library.slice(-LIMITS.library);
  return next;
}

export function trimLogs(state: ProjectState): ProjectState {
  return { ...state, feedback: state.feedback.slice(-LIMITS.feedback), validation: state.validation.slice(-LIMITS.validation) };
}

const clip = (text: string, max: number) => text.length > max ? text.slice(0, max - 1) + "…" : text;

/**
 * The bounded summary given to the model every turn: approved decisions in substance, open
 * proposals and questions by title, productions and progress. Details are read with get_creative_project.
 */
export function projectBrief(row: Pick<ProjectRow, "id" | "title" | "format" | "version">, state: ProjectState, maxChars = 9000): string {
  const approved = state.entries.filter((e) => e.status === "approved");
  const proposed = state.entries.filter((e) => e.status === "proposed");
  const lines: string[] = [`Creative project "${row.title}" (${row.id}, ${row.format}, memory v${row.version})` +
    (state.topic ? ` — topic: ${state.topic}` : "") + (state.subject ? `; subject: ${state.subject}` : "")];
  if (state.summary) lines.push("Summary: " + clip(state.summary, 800));
  if (approved.length) {
    lines.push("APPROVED decisions (binding; change only by proposing a replacement that supersedes them):");
    const budget = Math.max(300, Math.floor((maxChars * 0.55) / approved.length));
    for (const e of approved) lines.push(`- [${e.id}] ${e.area} · ${e.title}${e.needsReview ? ` ⚠ NEEDS REVIEW: ${e.needsReview}` : ""}\n  ${clip(e.content.replace(/\s+/g, " "), budget)}`);
  } else lines.push("No decisions have been approved yet.");
  if (proposed.length) lines.push("Open proposals (NOT approved): " + proposed.map((e) => `[${e.id}] ${e.area} · ${clip(e.title, 80)}${e.supersedes ? ` (would replace ${e.supersedes})` : ""}`).join("; "));
  const open = state.questions.filter((q) => q.status === "open");
  if (open.length) lines.push("Open questions: " + open.map((q) => `[${q.id}] ${clip(q.text, 160)}`).join("; "));
  if (state.productions.length) lines.push("Productions: " + state.productions.map((p) => `${p.role} "${clip(p.title, 60)}" ${p.productionId}`).join("; "));
  if (state.scenes.length) lines.push("Scene progress: " + state.scenes.slice(-30).map((s) => `${clip(s.name, 40)}=${s.status}`).join(", "));
  if (state.library.length) lines.push("Library concepts: " + state.library.slice(-40).map((l) => `${l.concept} (${l.status}${l.entryId ? " " + l.entryId : ""})`).join(", "));
  if (state.feedback.length) lines.push("Recent human feedback: " + state.feedback.slice(-5).map((f) => clip(f.text, 200)).join(" | "));
  if (state.validation.length) lines.push("Latest validation: " + clip(state.validation.at(-1)!.summary, 400));
  const text = lines.join("\n");
  return text.length > maxChars ? text.slice(0, maxChars - 60) + "\n… (truncated; read get_creative_project for the rest)" : text;
}
