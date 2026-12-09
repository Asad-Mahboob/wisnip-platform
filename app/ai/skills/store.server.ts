// Skill persistence over the caller's Supabase session. Row-level security restricts every table to
// super administrators; decisions (approve/reject) go through ai_decide_skill_version, which no AI
// tool calls. When the migration is not applied the built-in skills still work, read-only.
import type { SupabaseClient } from "@supabase/supabase-js";
import { createZip, readZip } from "../../lib/zip.server";
import { builtinSkills, SkillCatalog, type ResolvedSkill, type SkillSource, type SkillStateRow, type SkillVersionRow } from "./catalog";
import { buildSkillDocument, meta, serializeSkillMarkdown, skillHash, SkillFormatError, type SkillDocument } from "./format";

const missingTable = (message: string) => /does not exist|schema cache|relation .* does not exist/i.test(message);

export async function loadSkillState(db: SupabaseClient): Promise<{ state: SkillStateRow[]; versions: SkillVersionRow[]; available: boolean }> {
  const [skills, versions] = await Promise.all([
    db.from("ai_skills").select("slug,enabled,active_version_id,source"),
    db.from("ai_skill_versions").select("id,skill_slug,version,content,content_hash,origin,status,change_note,created_at,decided_at,decision_note")
      .order("created_at", { ascending: false }).limit(500),
  ]);
  const error = skills.error ?? versions.error;
  if (error) {
    if (missingTable(error.message)) return { state: [], versions: [], available: false };
    throw new Error("Unable to read skills: " + error.message);
  }
  return {
    available: true,
    state: (skills.data ?? []).map((row) => ({ slug: row.slug, enabled: row.enabled, activeVersionId: row.active_version_id, source: row.source as SkillSource })),
    versions: (versions.data ?? []).map((row) => ({ id: row.id, slug: row.skill_slug, version: row.version, content: row.content,
      contentHash: row.content_hash, origin: row.origin, status: row.status, changeNote: row.change_note, createdAt: row.created_at,
      decidedAt: row.decided_at, decisionNote: row.decision_note })),
  };
}

export async function loadSkillCatalog(db: SupabaseClient): Promise<SkillCatalog> {
  try {
    const { state, versions } = await loadSkillState(db);
    return new SkillCatalog(state, versions);
  } catch (error) {
    console.warn("Skill state unavailable; using built-in skills:", error instanceof Error ? error.message : error);
    return new SkillCatalog();
  }
}

/** Best-effort usage tracking; never fails the calling job. */
export async function recordSkillUsage(db: SupabaseClient, jobId: string | null, skills: Pick<ResolvedSkill, "slug" | "meta" | "hash">[], purpose: string) {
  if (!skills.length) return;
  try {
    const { error } = await db.from("ai_skill_usage").insert(skills.map((skill) => ({ job_id: jobId, skill_slug: skill.slug,
      version: skill.meta.version, content_hash: skill.hash, purpose: purpose.slice(0, 80) })));
    if (error && !missingTable(error.message)) console.warn("Skill usage not recorded:", error.message);
  } catch (error) {
    console.warn("Skill usage not recorded:", error instanceof Error ? error.message : error);
  }
}

export type SkillProposal = { skill: string; files?: Record<string, string>; origin: "human" | "ai" | "import"; changeNote: string };

/** Stores a new immutable version as pending. Identical content returns the existing version. */
export async function proposeSkillVersion(db: SupabaseClient, proposal: SkillProposal, expectedSlug?: string) {
  const document = buildSkillDocument(proposal.skill, proposal.files ?? {}, expectedSlug);
  const slug = document.frontmatter.name;
  const version = meta(document).version;
  const hash = skillHash(document);
  const builtin = builtinSkills().get(slug);
  if (builtin && skillHash(builtin) === hash) throw new SkillFormatError("This content is identical to the built-in skill.");
  const existing = await db.from("ai_skill_versions").select("id,status,version").eq("skill_slug", slug).eq("content_hash", hash).maybeSingle();
  if (existing.data) return { id: existing.data.id as string, slug, version: existing.data.version as string, status: existing.data.status as string, duplicate: true };
  const inserted = await db.from("ai_skill_versions").insert({ skill_slug: slug, version, content: { skill: serializeSkillMarkdown(document), files: document.files },
    content_hash: hash, origin: proposal.origin, change_note: proposal.changeNote.slice(0, 4000) }).select("id,status").single();
  if (inserted.error) {
    if (/duplicate key/.test(inserted.error.message)) throw new SkillFormatError(`Version ${version} of ${slug} already exists; bump metadata.version.`);
    throw new Error(inserted.error.message);
  }
  return { id: inserted.data.id as string, slug, version, status: inserted.data.status as string, duplicate: false };
}

export async function decideSkillVersion(db: SupabaseClient, versionId: string, approved: boolean, note: string) {
  const { error } = await db.rpc("ai_decide_skill_version", { p_version: versionId, p_approved: approved, p_note: note });
  if (error) throw new Error(error.message);
}

/** Activates an approved version, or the built-in version when versionId is null (rollback). */
export async function activateSkill(db: SupabaseClient, slug: string, versionId: string | null, source: SkillSource) {
  const { error } = await db.from("ai_skills").upsert({ slug, active_version_id: versionId, source: versionId ? source : "builtin" }, { onConflict: "slug" });
  if (error) throw new Error(error.message);
}

export async function setSkillEnabled(db: SupabaseClient, slug: string, enabled: boolean) {
  const current = await db.from("ai_skills").select("slug").eq("slug", slug).maybeSingle();
  const { error } = current.data
    ? await db.from("ai_skills").update({ enabled }).eq("slug", slug)
    : await db.from("ai_skills").insert({ slug, enabled, source: "builtin" });
  if (error) throw new Error(error.message);
}

/** A skill directory as a ZIP: <slug>/SKILL.md plus its files. */
export function exportSkillArchive(document: SkillDocument): Buffer {
  const slug = document.frontmatter.name;
  return createZip([{ path: `${slug}/SKILL.md`, data: serializeSkillMarkdown(document) },
    ...Object.entries(document.files).map(([path, content]) => ({ path: `${slug}/${path}`, data: content }))]);
}

/** Reads a skill from a ZIP (one directory with SKILL.md) or from a bare SKILL.md. Scripts are stored as text and never executed. */
export function importSkillArchive(bytes: Uint8Array, filename: string): { skill: string; files: Record<string, string>; slug: string } {
  if (/\.md$/i.test(filename)) {
    const skill = Buffer.from(bytes).toString("utf8");
    const document = buildSkillDocument(skill);
    return { skill, files: {}, slug: document.frontmatter.name };
  }
  const entries = readZip(bytes, { entries: 60, entryBytes: 300_000, totalBytes: 2_000_000 });
  const manifest = entries.find((entry) => /(^|\/)SKILL\.md$/.test(entry.path) && entry.path.split("/").length <= 2);
  if (!manifest) throw new SkillFormatError("The archive must contain SKILL.md at its root or in one top-level directory.");
  const root = manifest.path.includes("/") ? manifest.path.split("/")[0] + "/" : "";
  const files: Record<string, string> = {};
  for (const entry of entries) {
    if (entry === manifest || !entry.path.startsWith(root)) continue;
    const relative = entry.path.slice(root.length);
    if (/^\.|\/\./.test(relative)) continue;
    const text = entry.data.toString("utf8");
    if (text.includes("\u0000")) throw new SkillFormatError(`Binary file "${relative}" is not supported in skills.`);
    files[relative] = text;
  }
  const skill = manifest.data.toString("utf8");
  const document = buildSkillDocument(skill, files, root ? root.slice(0, -1) : undefined);
  return { skill, files: document.files, slug: document.frontmatter.name };
}
