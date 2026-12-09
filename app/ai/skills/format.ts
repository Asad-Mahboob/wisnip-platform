// Agent Skills format (agentskills.io specification): a directory whose SKILL.md starts with YAML
// frontmatter, followed by Markdown instructions, plus optional references/, scripts/, assets/.
// Only the frontmatter subset the specification uses is parsed: scalar fields and a one-level
// `metadata` map of strings. No YAML library is needed or trusted with imported content.
import { createHash } from "node:crypto";

export type SkillFrontmatter = {
  name: string;
  description: string;
  license?: string;
  compatibility?: string;
  allowedTools?: string[];
  metadata: Record<string, string>;
};

export type SkillDocument = {
  frontmatter: SkillFrontmatter;
  body: string;
  /** Supporting files by relative path (references/x.md, scripts/y.js, assets/z.json, examples/...). */
  files: Record<string, string>;
};

/** Wisnip-specific metadata conventions, all strings as the specification requires. */
export type SkillMeta = {
  version: string;
  stages: string[];
  triggers: string[];
  depends: string[];
  compatibility: string;
};

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const FILE = /^(references|scripts|assets|examples)\/[A-Za-z0-9._/-]{1,160}$/;
export const SKILL_LIMITS = { body: 60_000, file: 200_000, files: 40, total: 900_000 };

export class SkillFormatError extends Error {
  constructor(message: string) { super(message); this.name = "SkillFormatError"; }
}

function unquote(value: string): string {
  const v = value.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    if (v.startsWith('"')) {
      try { return JSON.parse(v) as string; } catch { return v.slice(1, -1); }
    }
    return v.slice(1, -1).replace(/''/g, "'");
  }
  return v;
}

/** Parses SKILL.md text into frontmatter and body. Throws SkillFormatError with a precise reason. */
export function parseSkillMarkdown(text: string): { frontmatter: SkillFrontmatter; body: string } {
  const normalized = text.replace(/^﻿/, "").replace(/\r\n/g, "\n");
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(normalized);
  if (!match) throw new SkillFormatError("SKILL.md must start with YAML frontmatter between --- lines.");
  const fields: Record<string, string> = {};
  const metadata: Record<string, string> = {};
  let section: "metadata" | "allowed" | null = null;
  const allowed: string[] = [];
  let folded: { key: string; lines: string[] } | null = null;
  const flushFolded = () => {
    if (folded) fields[folded.key] = folded.lines.join(" ").replace(/\s+/g, " ").trim();
    folded = null;
  };
  for (const raw of match[1].split("\n")) {
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const indented = /^\s+/.test(raw);
    if (indented && folded) { folded.lines.push(raw.trim()); continue; }
    if (indented && section === "metadata") {
      const pair = /^\s+([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(raw);
      if (!pair) throw new SkillFormatError(`Invalid metadata line: ${raw.trim()}`);
      metadata[pair[1]] = unquote(pair[2]);
      continue;
    }
    if (indented && section === "allowed") {
      const item = /^\s+-\s+(.+)$/.exec(raw);
      if (!item) throw new SkillFormatError(`Invalid allowed-tools line: ${raw.trim()}`);
      allowed.push(unquote(item[1]));
      continue;
    }
    flushFolded();
    section = null;
    const pair = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(raw);
    if (!pair) throw new SkillFormatError(`Invalid frontmatter line: ${raw}`);
    const [, key, value] = pair;
    if (key === "metadata" && !value.trim()) { section = "metadata"; continue; }
    if (key === "allowed-tools" && !value.trim()) { section = "allowed"; continue; }
    if (/^[>|]-?$/.test(value.trim())) { folded = { key, lines: [] }; continue; }
    fields[key] = unquote(value);
  }
  flushFolded();
  const name = fields.name ?? "";
  const description = fields.description ?? "";
  if (!NAME.test(name) || name.length > 64) throw new SkillFormatError("name must be 1–64 lowercase letters, digits and single hyphens.");
  if (!description || description.length > 1024) throw new SkillFormatError("description is required and at most 1024 characters.");
  if (fields.compatibility && fields.compatibility.length > 500) throw new SkillFormatError("compatibility is at most 500 characters.");
  const allowedTools = allowed.length ? allowed : fields["allowed-tools"] ? fields["allowed-tools"].split(/\s+/).filter(Boolean) : undefined;
  const body = match[2].trim();
  if (!body) throw new SkillFormatError("SKILL.md needs instructions after the frontmatter.");
  if (body.length > SKILL_LIMITS.body) throw new SkillFormatError(`SKILL.md instructions exceed ${SKILL_LIMITS.body} characters; move detail into references/.`);
  return {
    frontmatter: { name, description, metadata,
      ...(fields.license ? { license: fields.license } : {}),
      ...(fields.compatibility ? { compatibility: fields.compatibility } : {}),
      ...(allowedTools ? { allowedTools } : {}) },
    body,
  };
}

export function serializeSkillMarkdown(document: Pick<SkillDocument, "frontmatter" | "body">): string {
  const f = document.frontmatter;
  const scalar = (value: string) => JSON.stringify(value);
  const lines = ["---", `name: ${f.name}`, `description: ${scalar(f.description)}`];
  if (f.license) lines.push(`license: ${scalar(f.license)}`);
  if (f.compatibility) lines.push(`compatibility: ${scalar(f.compatibility)}`);
  if (f.allowedTools?.length) lines.push("allowed-tools:", ...f.allowedTools.map((tool) => `  - ${tool}`));
  const meta = Object.entries(f.metadata);
  if (meta.length) lines.push("metadata:", ...meta.map(([key, value]) => `  ${key}: ${scalar(value)}`));
  lines.push("---", "", document.body.trim(), "");
  return lines.join("\n");
}

/** Validates a full skill (SKILL.md text plus files). */
export function buildSkillDocument(skill: string, files: Record<string, string> = {}, expectedName?: string): SkillDocument {
  const { frontmatter, body } = parseSkillMarkdown(skill);
  if (expectedName && frontmatter.name !== expectedName)
    throw new SkillFormatError(`The skill's name "${frontmatter.name}" must match its directory "${expectedName}".`);
  const entries = Object.entries(files);
  if (entries.length > SKILL_LIMITS.files) throw new SkillFormatError(`A skill may contain at most ${SKILL_LIMITS.files} files.`);
  let total = skill.length;
  for (const [path, content] of entries) {
    if (!FILE.test(path) || path.includes("..")) throw new SkillFormatError(`Unsupported skill file path "${path}".`);
    if (content.length > SKILL_LIMITS.file) throw new SkillFormatError(`${path} exceeds ${SKILL_LIMITS.file} characters.`);
    total += content.length;
  }
  if (total > SKILL_LIMITS.total) throw new SkillFormatError("The skill is too large.");
  meta({ frontmatter, body, files });
  return { frontmatter, body, files: Object.fromEntries(entries.sort(([a], [b]) => a.localeCompare(b))) };
}

const list = (value: string | undefined) => (value ?? "").split(",").map((item) => item.trim()).filter(Boolean);

export function meta(document: SkillDocument): SkillMeta {
  const m = document.frontmatter.metadata;
  const version = m.version ?? "1.0.0";
  if (!/^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(version)) throw new SkillFormatError(`metadata.version "${version}" is not semantic.`);
  return { version, stages: list(m.stages), triggers: list(m.triggers).map((t) => t.toLowerCase()), depends: list(m.depends),
    compatibility: document.frontmatter.compatibility ?? "" };
}

/** Content identity of a skill: SKILL.md and every file, path-ordered. */
export function skillHash(document: SkillDocument): string {
  const hash = createHash("sha256");
  hash.update(serializeSkillMarkdown(document));
  for (const [path, content] of Object.entries(document.files).sort(([a], [b]) => a.localeCompare(b)))
    hash.update("\0" + path + "\0" + content);
  return hash.digest("hex");
}

export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => v.split(/[-+]/)[0].split(".").map(Number);
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return a.localeCompare(b);
}
