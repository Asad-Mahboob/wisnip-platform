// Skill catalog: built-in skills shipped with the application, merged with administrator state
// (enabled, active version) and imported or proposed versions stored in the database. Selection is
// task-specific and progressive: models first see names and descriptions, then load full
// instructions, then individual reference files on demand.
import { buildSkillDocument, compareVersions, meta, serializeSkillMarkdown, skillHash, type SkillDocument, type SkillMeta } from "./format";

const skillFiles = import.meta.glob("./library/*/SKILL.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const supportFiles = import.meta.glob(["./library/*/references/**", "./library/*/scripts/**", "./library/*/assets/**", "./library/*/examples/**"],
  { query: "?raw", import: "default", eager: true }) as Record<string, string>;

export type SkillSource = "builtin" | "imported" | "generated";

export type ResolvedSkill = {
  slug: string;
  document: SkillDocument;
  meta: SkillMeta;
  hash: string;
  /** Database version id when the active version is not the built-in one. */
  versionId: string | null;
  source: SkillSource;
  enabled: boolean;
};

export type SkillStateRow = { slug: string; enabled: boolean; activeVersionId: string | null; source: SkillSource };
export type SkillVersionRow = { id: string; slug: string; version: string; content: { skill: string; files?: Record<string, string> };
  contentHash: string; origin: "builtin" | "human" | "ai" | "import"; status: "pending" | "approved" | "rejected";
  changeNote: string; createdAt: string; decidedAt: string | null; decisionNote: string };

let builtinCache: Map<string, SkillDocument> | null = null;

/** Built-in skills, validated once. A malformed built-in skill is a build defect and throws. */
export function builtinSkills(): Map<string, SkillDocument> {
  if (builtinCache) return builtinCache;
  const result = new Map<string, SkillDocument>();
  for (const [path, text] of Object.entries(skillFiles)) {
    const slug = /\.\/library\/([^/]+)\/SKILL\.md$/.exec(path)![1];
    const prefix = `./library/${slug}/`;
    const files = Object.fromEntries(Object.entries(supportFiles).filter(([file]) => file.startsWith(prefix))
      .map(([file, content]) => [file.slice(prefix.length), content]));
    result.set(slug, buildSkillDocument(text, files, slug));
  }
  builtinCache = result;
  return result;
}

export class SkillCatalog {
  private skills = new Map<string, ResolvedSkill>();

  constructor(state: SkillStateRow[] = [], versions: SkillVersionRow[] = [], builtins = builtinSkills()) {
    const stateBySlug = new Map(state.map((row) => [row.slug, row]));
    const slugs = new Set([...builtins.keys(), ...state.map((row) => row.slug)]);
    for (const slug of slugs) {
      const row = stateBySlug.get(slug);
      const version = row?.activeVersionId ? versions.find((v) => v.id === row.activeVersionId && v.status === "approved") : undefined;
      let document: SkillDocument | undefined;
      if (version) {
        try { document = buildSkillDocument(version.content.skill, version.content.files ?? {}, slug); } catch { document = undefined; }
      }
      document ??= builtins.get(slug);
      if (!document) continue;
      this.skills.set(slug, { slug, document, meta: meta(document), hash: skillHash(document), versionId: version?.id ?? null,
        source: version ? row!.source : "builtin", enabled: row?.enabled ?? true });
    }
  }

  /** A catalog over an exact set of skills (e.g. those pinned to a job). */
  static of(skills: ResolvedSkill[]): SkillCatalog {
    const catalog = new SkillCatalog([], [], new Map());
    for (const skill of skills) catalog.skills.set(skill.slug, skill);
    return catalog;
  }

  all(): ResolvedSkill[] { return [...this.skills.values()].sort((a, b) => a.slug.localeCompare(b.slug)); }
  enabled(): ResolvedSkill[] { return this.all().filter((skill) => skill.enabled); }
  get(slug: string): ResolvedSkill | undefined { return this.skills.get(slug); }

  /**
   * Task-specific selection: skills declared for the stage, plus skills whose triggers appear in
   * the task text, plus their dependencies. Deterministic, so a job's selection is reproducible.
   */
  select(input: { stage?: string; text?: string; include?: string[]; limit?: number }): ResolvedSkill[] {
    const text = (input.text ?? "").toLowerCase();
    const scored = this.enabled().map((skill) => {
      let score = 0;
      if (input.stage && skill.meta.stages.includes(input.stage)) score += 3;
      for (const trigger of skill.meta.triggers) if (trigger && containsTerm(text, trigger)) score += 1;
      if (input.include?.includes(skill.slug)) score += 100;
      return { skill, score };
    }).filter((item) => item.score >= (input.stage ? 3 : 1)).sort((a, b) => b.score - a.score || a.skill.slug.localeCompare(b.skill.slug));
    const chosen = new Map<string, ResolvedSkill>();
    const add = (skill: ResolvedSkill, depth = 0) => {
      if (chosen.has(skill.slug) || depth > 3) return;
      chosen.set(skill.slug, skill);
      for (const dependency of skill.meta.depends) { const found = this.get(dependency); if (found?.enabled) add(found, depth + 1); }
    };
    for (const { skill } of scored.slice(0, input.limit ?? 4)) add(skill);
    return [...chosen.values()];
  }

  /** Level 1 of progressive disclosure: one line per enabled skill. */
  index(): string {
    return this.enabled().map((skill) => `- ${skill.slug} (v${skill.meta.version}): ${skill.document.frontmatter.description}`).join("\n");
  }
}

function containsTerm(text: string, term: string) {
  if (term.includes(" ")) return text.includes(term);
  return new RegExp(`(^|[^a-z0-9])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`).test(text);
}

/** Level 2: full instructions, with the list of reference files that can be read on demand. */
export function renderSkill(skill: Pick<ResolvedSkill, "slug" | "document" | "meta">, options: { inlineReferences?: string[] } = {}): string {
  const files = Object.keys(skill.document.files);
  const inline = (options.inlineReferences ?? []).filter((path) => skill.document.files[path] !== undefined);
  return [`<skill name="${skill.slug}" version="${skill.meta.version}">`, skill.document.body,
    files.length ? `\nReference files (read with read_skill_file when needed): ${files.join(", ")}` : "",
    ...inline.map((path) => `\n--- ${path} ---\n${skill.document.files[path]}`), "</skill>"].filter(Boolean).join("\n");
}

/** Pinned skills recorded on a job so a resumed or re-run job uses identical instructions. */
export type PinnedSkill = { slug: string; version: string; hash: string; versionId: string | null; skill: string; files: Record<string, string> };

export function pinSkills(skills: ResolvedSkill[]): PinnedSkill[] {
  return skills.map((skill) => ({ slug: skill.slug, version: skill.meta.version, hash: skill.hash, versionId: skill.versionId,
    skill: serializeSkillMarkdown(skill.document), files: skill.document.files }));
}

export function restorePinned(pinned: PinnedSkill[]): ResolvedSkill[] {
  return pinned.map((item) => {
    const document = buildSkillDocument(item.skill, item.files, item.slug);
    return { slug: item.slug, document, meta: meta(document), hash: item.hash, versionId: item.versionId,
      source: item.versionId ? "imported" : "builtin", enabled: true };
  });
}

/** Chooses the newest approved version for display; activation remains an explicit decision. */
export function latestApproved(versions: SkillVersionRow[], slug: string) {
  return versions.filter((v) => v.slug === slug && v.status === "approved").sort((a, b) => compareVersions(b.version, a.version))[0];
}
