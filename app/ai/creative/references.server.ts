// Creative Standards registry: human-approved reference material kept apart from unverified AI
// output by status. Retrieval ranks approved references by overlap with the task's subject, style
// and technique tags and by text relevance, so prompts receive a few relevant examples.
import type { SupabaseClient } from "@supabase/supabase-js";

export type ReferenceKind = "production" | "scene" | "resource" | "frames" | "direction" | "pattern" | "convention" | "feedback" | "correction";
export type ReferenceStatus = "candidate" | "approved" | "rejected";
export type ReferenceRow = {
  id: string; kind: ReferenceKind; status: ReferenceStatus; origin: "human" | "ai"; title: string; summary: string;
  subjects: string[]; styles: string[]; techniques: string[]; productionId: string | null; revisionId: string | null;
  sceneId: string | null; resourceId: string | null; content: Record<string, unknown>; evaluation: Record<string, unknown>;
  metrics: Record<string, unknown>; decisionNote: string; createdAt: string; decidedAt: string | null;
};

const COLUMNS = "id,kind,status,origin,title,summary,subjects,styles,techniques,production_id,revision_id,scene_id,resource_id,content,evaluation,metrics,decision_note,created_at,decided_at";
const missing = (message: string) => /does not exist|schema cache/i.test(message);

function toRow(row: Record<string, unknown>): ReferenceRow {
  return { id: row.id as string, kind: row.kind as ReferenceKind, status: row.status as ReferenceStatus, origin: row.origin as "human" | "ai",
    title: row.title as string, summary: row.summary as string, subjects: row.subjects as string[], styles: row.styles as string[],
    techniques: row.techniques as string[], productionId: row.production_id as string | null, revisionId: row.revision_id as string | null,
    sceneId: row.scene_id as string | null, resourceId: row.resource_id as string | null, content: (row.content ?? {}) as Record<string, unknown>,
    evaluation: (row.evaluation ?? {}) as Record<string, unknown>, metrics: (row.metrics ?? {}) as Record<string, unknown>,
    decisionNote: row.decision_note as string, createdAt: row.created_at as string, decidedAt: row.decided_at as string | null };
}

const norm = (values: string[] = []) => values.map((v) => v.trim().toLowerCase()).filter(Boolean);

export async function searchReferences(db: SupabaseClient, input: { query?: string; kind?: ReferenceKind; subjects?: string[]; styles?: string[];
  techniques?: string[]; status?: ReferenceStatus; limit?: number }) {
  let query = db.from("creative_references").select(COLUMNS).eq("status", input.status ?? "approved").order("created_at", { ascending: false }).limit(200);
  if (input.kind) query = query.eq("kind", input.kind);
  const { data, error } = await query;
  if (error) { if (missing(error.message)) return []; throw new Error(error.message); }
  const words = norm((input.query ?? "").split(/\W+/)).filter((w) => w.length > 2);
  const [subjects, styles, techniques] = [norm(input.subjects), norm(input.styles), norm(input.techniques)];
  return (data ?? []).map((raw) => toRow(raw as Record<string, unknown>)).map((row) => {
    const text = (row.title + " " + row.summary).toLowerCase();
    const overlap = (a: string[], b: string[]) => a.filter((x) => norm(b).includes(x)).length;
    const score = words.filter((w) => text.includes(w)).length + 2 * overlap(subjects, row.subjects) + 2 * overlap(styles, row.styles) + 2 * overlap(techniques, row.techniques);
    return { row, score };
  }).filter(({ score }) => score > 0 || (!words.length && !subjects.length && !styles.length && !techniques.length))
    .sort((a, b) => b.score - a.score).slice(0, input.limit ?? 6)
    .map(({ row }) => ({ id: row.id, kind: row.kind, status: row.status, origin: row.origin, title: row.title, summary: row.summary,
      subjects: row.subjects, styles: row.styles, techniques: row.techniques, productionId: row.productionId, sceneId: row.sceneId,
      hasCode: typeof row.content.code === "string", decisionNote: row.decisionNote }));
}

export async function getReference(db: SupabaseClient, id: string): Promise<ReferenceRow | null> {
  const { data, error } = await db.from("creative_references").select(COLUMNS).eq("id", id).maybeSingle();
  if (error) { if (missing(error.message)) return null; throw new Error(error.message); }
  return data ? toRow(data as Record<string, unknown>) : null;
}

export async function proposeReference(db: SupabaseClient, input: { kind: ReferenceKind; title: string; summary?: string; subjects?: string[];
  styles?: string[]; techniques?: string[]; productionId?: string; revisionId?: string; sceneId?: string; resourceId?: string;
  content?: Record<string, unknown>; evaluation?: Record<string, unknown>; metrics?: Record<string, unknown>; origin: "human" | "ai";
  status?: ReferenceStatus; decisionNote?: string }) {
  const { data, error } = await db.from("creative_references").insert({ kind: input.kind, title: input.title, summary: input.summary ?? "",
    subjects: norm(input.subjects), styles: norm(input.styles), techniques: norm(input.techniques), production_id: input.productionId ?? null,
    revision_id: input.revisionId ?? null, scene_id: input.sceneId ?? null, resource_id: input.resourceId ?? null, content: input.content ?? {},
    evaluation: input.evaluation ?? {}, metrics: input.metrics ?? {}, origin: input.origin,
    status: input.origin === "human" ? input.status ?? "candidate" : "candidate", decision_note: input.decisionNote ?? "" }).select("id").single();
  if (error) throw new Error(missing(error.message) ? "The Creative Standards registry requires migration 20261210100000." : error.message);
  return data.id as string;
}

export async function decideReference(db: SupabaseClient, id: string, status: ReferenceStatus, note: string) {
  const { error } = await db.rpc("ai_decide_creative_reference", { p_reference: id, p_status: status, p_note: note });
  if (error) throw new Error(error.message);
}

/** Approved examples formatted for a generation prompt: concise, with code only when it is small enough to learn from. */
export async function referencesForPrompt(db: SupabaseClient, task: { query: string; techniques?: string[]; styles?: string[]; subjects?: string[] }, limit = 2,
  options: { includeCode?: boolean } = {}) {
  try {
    const hits = await searchReferences(db, { ...task, status: "approved", limit });
    const rejected = await searchReferences(db, { ...task, status: "rejected", limit: 2 });
    const parts: string[] = [];
    for (const hit of hits) {
      const full = await getReference(db, hit.id);
      if (!full) continue;
      const code = options.includeCode !== false && typeof full.content.code === "string" && full.content.code.length < 16_000 ? `\n\`\`\`jsx\n${full.content.code}\n\`\`\`` : "";
      parts.push(`Approved reference (${full.kind}, id ${full.id}): ${full.title}\n${full.summary}${full.decisionNote ? `\nWhy it was approved: ${full.decisionNote}` : ""}${code}`);
    }
    for (const hit of rejected) parts.push(`Rejected example (avoid): ${hit.title} — ${hit.decisionNote}`);
    return parts.join("\n\n");
  } catch {
    return "";
  }
}
