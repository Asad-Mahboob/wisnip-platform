// The AI's logical Studio workspace: what it is working on and what it has established, persisted per
// conversation across turns. It is not a Studio session or a browser process: executions are bounded
// and start fresh; the workspace keeps their results.
//
// Rules that keep it trustworthy:
//  • Live facts (title, scenes, interaction structure, narration status, draft version) are re-derived
//    from the saved draft every turn; only what cannot be re-derived is stored (focus, observations,
//    findings, measurements).
//  • Every observation records the draft version and content digest it was made on. When the draft
//    changes, observations become stale and are reported as such, never as current.
//  • Perception is labelled: "seen" only when a vision model actually received the images, "not-seen"
//    when images were produced but no model perceived them, "technical" for measurements (audio
//    metrics, runtime state, frame statistics), which are not perceptual judgements.
// Pure and client-safe; persistence is in the AI store, tools in workspace-tools.server.ts.
import type { Production } from "../../production";
import { analyzeInteraction, validateInteraction } from "../../production/interaction";

export type Perception = "seen" | "not-seen" | "heard" | "technical";
export type Observation = {
  id: string; at: string; productionId: string; version: number; digest: string;
  kind: "frames" | "execution" | "audio" | "narration" | "review" | "note";
  summary: string; perception: Perception;
};
export type Finding = {
  id: string; at: string; productionId?: string; version?: number;
  severity: "blocker" | "major" | "minor" | "note";
  text: string; status: "open" | "fixed" | "dismissed"; resolution?: string; source: string;
};
export type Workspace = {
  version: 1;
  productionId?: string;
  focus?: { sceneId?: string; frame?: number; note?: string };
  observations: Observation[];
  findings: Finding[];
  /** Measured narration durations (seconds) by audio element id, with the text digest they were measured for. */
  narration: Record<string, { seconds: number; digest: string; at: string }>;
};

export const WORKSPACE_LIMITS = { observations: 40, findings: 60, narration: 200, summary: 600, finding: 400 } as const;

export const emptyWorkspace = (): Workspace => ({ version: 1, observations: [], findings: [], narration: {} });

/** Tolerant reading: malformed parts are dropped instead of failing the conversation. */
export function readWorkspace(value: unknown): Workspace {
  const base = emptyWorkspace();
  if (!value || typeof value !== "object") return base;
  const v = value as Partial<Workspace>;
  const list = <T>(x: unknown, ok: (item: T) => boolean): T[] => Array.isArray(x) ? (x as T[]).filter((item) => item && typeof item === "object" && ok(item)) : [];
  return {
    version: 1,
    ...(typeof v.productionId === "string" ? { productionId: v.productionId } : {}),
    ...(v.focus && typeof v.focus === "object" ? { focus: { ...(typeof v.focus.sceneId === "string" ? { sceneId: v.focus.sceneId } : {}),
      ...(Number.isInteger(v.focus.frame) ? { frame: v.focus.frame } : {}), ...(typeof v.focus.note === "string" ? { note: v.focus.note.slice(0, 300) } : {}) } } : {}),
    observations: list<Observation>(v.observations, (o) => typeof o.id === "string" && typeof o.summary === "string").slice(-WORKSPACE_LIMITS.observations),
    findings: list<Finding>(v.findings, (f) => typeof f.id === "string" && typeof f.text === "string").slice(-WORKSPACE_LIMITS.findings),
    narration: v.narration && typeof v.narration === "object" ? Object.fromEntries(Object.entries(v.narration)
      .filter(([, m]) => m && Number.isFinite((m as { seconds: number }).seconds)).slice(-WORKSPACE_LIMITS.narration)) : {},
  };
}

/** Digest of a production's content, independent of key order (FNV-1a over a canonical serialization). */
export function productionDigest(production: Production): string {
  const canonical = (value: unknown): string => {
    if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
    if (value && typeof value === "object") return "{" + Object.keys(value).sort().map((k) => JSON.stringify(k) + ":" + canonical((value as Record<string, unknown>)[k])).join(",") + "}";
    return JSON.stringify(value) ?? "null";
  };
  const text = canonical(production);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { hash ^= text.charCodeAt(i); hash = Math.imul(hash, 0x01000193); }
  return (hash >>> 0).toString(16).padStart(8, "0") + text.length.toString(16);
}

const nextId = (prefix: string, items: { id: string }[]) => {
  const used = new Set(items.map((i) => i.id));
  let n = items.length + 1;
  while (used.has(prefix + n)) n++;
  return prefix + n;
};

export function recordObservation(ws: Workspace, input: Omit<Observation, "id" | "at">, now: string): Workspace {
  const next = structuredClone(ws);
  next.productionId = input.productionId;
  next.observations.push({ ...input, summary: input.summary.slice(0, WORKSPACE_LIMITS.summary), id: nextId("o", next.observations), at: now });
  next.observations = next.observations.slice(-WORKSPACE_LIMITS.observations);
  return next;
}

export function recordFinding(ws: Workspace, input: Omit<Finding, "id" | "at" | "status">, now: string): { workspace: Workspace; id: string } {
  const next = structuredClone(ws);
  const id = nextId("f", next.findings);
  next.findings.push({ ...input, text: input.text.slice(0, WORKSPACE_LIMITS.finding), id, at: now, status: "open" });
  // Keep every open finding; drop the oldest resolved ones first.
  while (next.findings.length > WORKSPACE_LIMITS.findings) {
    const resolved = next.findings.findIndex((f) => f.status !== "open");
    next.findings.splice(resolved >= 0 ? resolved : 0, 1);
  }
  return { workspace: next, id };
}

export function resolveFinding(ws: Workspace, id: string, status: "fixed" | "dismissed", resolution: string): Workspace {
  const next = structuredClone(ws);
  const finding = next.findings.find((f) => f.id === id);
  if (!finding) throw new Error(`No finding "${id}".`);
  finding.status = status;
  finding.resolution = resolution.slice(0, 300);
  return next;
}

/** Live facts about the draft, re-derived every turn (never stored). */
export function liveFacts(production: Production, version: number) {
  const fps = production.settings.fps;
  const narration = production.scenes.flatMap((scene) => scene.audio.filter((a) => a.source.type === "narration")
    .map((a) => ({ id: a.id, sceneId: scene.id, prepared: !!(a.source as { preparedResourceRefId?: string }).preparedResourceRefId })));
  const interaction = production.interaction;
  const report = interaction ? analyzeInteraction(production) : null;
  return {
    productionId: production.id, title: production.title, version, digest: productionDigest(production), mode: production.settings.mode,
    seconds: production.scenes.reduce((n, s) => n + s.durationInFrames, 0) / fps,
    scenes: production.scenes.map((s) => ({ id: s.id, name: s.name, seconds: s.durationInFrames / fps })),
    narration: { total: narration.length, prepared: narration.filter((n) => n.prepared).length, ids: narration.map((n) => n.id) },
    interaction: interaction ? {
      variables: interaction.variables.map((v) => v.key), checkpoints: interaction.checkpoints.map((c) => `${c.id}@${c.sceneId}:${c.frame}`),
      regions: interaction.regions.length, routes: interaction.routes.length,
      errors: validateInteraction(production).map((i) => i.message).slice(0, 5), warnings: (report?.warnings ?? []).slice(0, 5),
    } : null,
  };
}

/**
 * The bounded per-turn workspace brief. Observations made on another draft version are marked stale;
 * perception labels are always shown so the model never presents unseen images or technical metrics as
 * perceived.
 */
export function workspaceBrief(ws: Workspace, live: ReturnType<typeof liveFacts> | null, options: { studio?: { sceneId?: string; frame?: number; unsaved?: boolean } } = {}): string {
  const lines: string[] = [];
  if (live) {
    lines.push(`Production "${live.title}" [${live.productionId}] draft v${live.version}, ${live.mode}, ${live.seconds.toFixed(1)} s: ` +
      live.scenes.map((s, i) => `${i + 1}. ${s.name} [${s.id}] ${s.seconds.toFixed(1)}s`).join("; ") + ".");
    if (live.narration.total) lines.push(`Narration: ${live.narration.prepared}/${live.narration.total} clip(s) prepared, ` +
      `${live.narration.ids.filter((id) => ws.narration[id]).length} with measured durations` +
      (live.narration.ids.some((id) => ws.narration[id]) ? " (" + live.narration.ids.filter((id) => ws.narration[id]).map((id) => `${id}: ${ws.narration[id].seconds.toFixed(2)} s`).slice(0, 8).join(", ") + ")" : "") + ".");
    if (live.interaction) lines.push(`Interactive Timeline: variables ${live.interaction.variables.join(", ") || "none"}; checkpoints ${live.interaction.checkpoints.join(", ") || "none"}; ` +
      `${live.interaction.regions} region(s), ${live.interaction.routes} route(s)` +
      (live.interaction.errors.length ? `; ERRORS: ${live.interaction.errors.join(" | ")}` : "") +
      (live.interaction.warnings.length ? `; warnings: ${live.interaction.warnings.join(" | ")}` : "") + ".");
  }
  const focus = options.studio?.sceneId ? options.studio : ws.focus;
  if (focus?.sceneId || focus?.frame !== undefined) lines.push(`Focus: scene ${focus.sceneId ?? "?"}${focus.frame !== undefined ? ` frame ${focus.frame}` : ""}${ws.focus?.note ? ` (${ws.focus.note})` : ""}.`);
  if (options.studio?.unsaved) lines.push("Studio has UNSAVED edits that are not in the draft you see.");
  const relevant = ws.observations.filter((o) => !live || o.productionId === live.productionId).slice(-6);
  if (relevant.length) {
    lines.push("Recent observations (newest last):");
    for (const o of relevant) {
      const stale = live && (o.version !== live.version || o.digest !== live.digest) ? ` STALE (made on v${o.version}; the draft changed since)` : "";
      lines.push(`- ${o.id} ${o.kind} [${o.perception}]${stale}: ${o.summary}`);
    }
  }
  const open = ws.findings.filter((f) => f.status === "open" && (!live || !f.productionId || f.productionId === live.productionId));
  if (open.length) {
    lines.push(`Open findings (${open.length}; resolve with resolve_finding once verified):`);
    for (const f of open.slice(-8)) lines.push(`- ${f.id} [${f.severity}] ${f.text}`);
  }
  return lines.join("\n").slice(0, 3500);
}
