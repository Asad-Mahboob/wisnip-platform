import { useState } from "react";
import { data, Link, useRevalidator } from "react-router";
import { z } from "zod";
import type { Route } from "./+types/ai-skills";
import { builtinSkills, SkillCatalog } from "../../ai/skills/catalog";
import { buildSkillDocument, serializeSkillMarkdown, SkillFormatError } from "../../ai/skills/format";
import type { SkillEvaluation } from "../../ai/skills/evaluate.server";
// The AI runtime loads on demand so it never joins public cold starts.
const requireAiAccess: typeof import("../../ai/server/policy.server").requireAiAccess = async (...args) =>
  (await import("../../ai/server/policy.server")).requireAiAccess(...args);
import { activateSkill, decideSkillVersion, exportSkillArchive, importSkillArchive, loadSkillState, proposeSkillVersion, setSkillEnabled } from "../../ai/skills/store.server";
import { compactDiff, lineDiff } from "../../lib/diff";
import { formatDate } from "../../lib/format";
import { validatedMutationOrigin } from "../../lib/request-origin.server";
import { adminButton, adminInput, adminPage, adminPrimary, adminSurface, Notice, PageHeading, Status } from "../../components/admin/management-ui";

export async function loader({ request, context }: Route.LoaderArgs) {
  const { supabase, headers } = await requireAiAccess(request, context);
  headers.set("Cache-Control", "private, no-store");
  const { state, versions, available } = await loadSkillState(supabase);
  const catalog = new SkillCatalog(state, versions);
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const [usage, evaluations] = await Promise.all([
    supabase.from("ai_skill_usage").select("skill_slug").gte("created_at", since).limit(5000),
    supabase.from("ai_skill_evaluations").select("skill_slug,version,task,model,with_skill,without_skill,created_at").order("created_at", { ascending: false }).limit(100),
  ]);
  const counts = new Map<string, number>();
  for (const row of (usage.data ?? []) as { skill_slug: string }[]) counts.set(row.skill_slug, (counts.get(row.skill_slug) ?? 0) + 1);
  return data({
    available,
    skills: catalog.all().map((skill) => ({ slug: skill.slug, description: skill.document.frontmatter.description, version: skill.meta.version,
      source: skill.source, enabled: skill.enabled, activeVersionId: skill.versionId, builtin: builtinSkills().has(skill.slug), stages: skill.meta.stages,
      files: Object.keys(skill.document.files), uses: counts.get(skill.slug) ?? 0 })),
    versions: versions.map((v) => ({ id: v.id, slug: v.slug, version: v.version, origin: v.origin, status: v.status, changeNote: v.changeNote,
      createdAt: v.createdAt, decidedAt: v.decidedAt, decisionNote: v.decisionNote })),
    evaluations: ((evaluations.data ?? []) as { skill_slug: string; version: string; task: string; model: string; with_skill: { score: number | null; verdict?: string };
      without_skill: { score: number | null }; created_at: string }[]).map((e) => ({ slug: e.skill_slug, version: e.version, task: e.task, model: e.model,
      withScore: e.with_skill.score, withoutScore: e.without_skill.score, verdict: e.with_skill.verdict ?? "", at: e.created_at })),
  }, { headers });
}

const intents = z.discriminatedUnion("intent", [
  z.strictObject({ intent: z.literal("enable"), slug: z.string().max(64), enabled: z.boolean() }),
  z.strictObject({ intent: z.literal("decide"), versionId: z.uuid(), approved: z.boolean(), note: z.string().max(2000).default("") }),
  z.strictObject({ intent: z.literal("activate"), slug: z.string().max(64), versionId: z.uuid().nullable() }),
  z.strictObject({ intent: z.literal("import"), filename: z.string().max(200), base64: z.string().max(4_000_000), changeNote: z.string().max(4000).default("") }),
  z.strictObject({ intent: z.literal("export"), slug: z.string().max(64), versionId: z.uuid().nullable() }),
  z.strictObject({ intent: z.literal("compare"), versionId: z.uuid() }),
  z.strictObject({ intent: z.literal("view"), slug: z.string().max(64), versionId: z.uuid().nullable() }),
  z.strictObject({ intent: z.literal("evaluate"), slug: z.string().max(64), task: z.string().trim().min(10).max(8000) }),
]);

export async function action({ request, context }: Route.ActionArgs) {
  const { supabase, headers, store } = await requireAiAccess(request, context);
  if (!validatedMutationOrigin(request)) return data({ error: "Invalid request origin." }, { status: 403, headers });
  const parsed = intents.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return data({ error: "Invalid request." }, { status: 400, headers });
  const body = parsed.data;
  try {
    const { state, versions } = await loadSkillState(supabase);
    const catalog = new SkillCatalog(state, versions);
    switch (body.intent) {
      case "enable":
        await setSkillEnabled(supabase, body.slug, body.enabled);
        await store.audit({ action: body.enabled ? "ai.skill.enabled" : "ai.skill.disabled", targetType: "ai-skill", targetId: body.slug, summary: `${body.enabled ? "Enabled" : "Disabled"} ${body.slug}` });
        return data({ ok: true }, { headers });
      case "decide":
        // The RPC checks ai.configure and records the decision in the audit log.
        await decideSkillVersion(supabase, body.versionId, body.approved, body.note);
        return data({ ok: true }, { headers });
      case "activate": {
        const version = body.versionId ? versions.find((v) => v.id === body.versionId) : null;
        if (body.versionId && version?.status !== "approved") return data({ error: "Only approved versions can be activated." }, { status: 409, headers });
        await activateSkill(supabase, body.slug, body.versionId, version?.origin === "ai" ? "generated" : "imported");
        await store.audit({ action: body.versionId ? "ai.skill.activated" : "ai.skill.rolled_back", targetType: "ai-skill", targetId: body.slug,
          summary: body.versionId ? `Activated ${body.slug} v${version!.version}` : `Rolled ${body.slug} back to the built-in version`, changes: { versionId: body.versionId } });
        return data({ ok: true }, { headers });
      }
      case "import": {
        const archive = importSkillArchive(Buffer.from(body.base64, "base64"), body.filename);
        const proposal = await proposeSkillVersion(supabase, { skill: archive.skill, files: archive.files, origin: "import",
          changeNote: body.changeNote || `Imported from ${body.filename}` });
        await store.audit({ action: "ai.skill.imported", targetType: "ai-skill", targetId: proposal.slug, summary: `Imported ${proposal.slug} v${proposal.version} (pending review)` });
        return data({ ok: true, proposal }, { headers });
      }
      case "view": {
        const version = body.versionId ? versions.find((v) => v.id === body.versionId) : null;
        const document = version ? buildSkillDocument(version.content.skill, version.content.files ?? {}, body.slug)
          : catalog.get(body.slug)?.document ?? builtinSkills().get(body.slug);
        if (!document) return data({ error: "Skill not found." }, { status: 404, headers });
        return data({ ok: true, label: version ? `v${version.version} (${version.status})` : "active version",
          files: { "SKILL.md": serializeSkillMarkdown(document), ...document.files } }, { headers });
      }
      case "export": {
        const version = body.versionId ? versions.find((v) => v.id === body.versionId) : null;
        const document = version ? buildSkillDocument(version.content.skill, version.content.files ?? {}, body.slug)
          : catalog.get(body.slug)?.document ?? builtinSkills().get(body.slug);
        if (!document) return data({ error: "Skill not found." }, { status: 404, headers });
        return data({ ok: true, filename: `${body.slug}-${version?.version ?? "active"}.zip`, base64: exportSkillArchive(document).toString("base64") }, { headers });
      }
      case "compare": {
        const version = versions.find((v) => v.id === body.versionId);
        if (!version) return data({ error: "Version not found." }, { status: 404, headers });
        const current = catalog.get(version.slug);
        const before = current ? serializeSkillMarkdown(current.document) : "";
        const after = serializeSkillMarkdown(buildSkillDocument(version.content.skill, version.content.files ?? {}, version.slug));
        const files = Object.keys({ ...(current?.document.files ?? {}), ...(version.content.files ?? {}) })
          .filter((f) => current?.document.files[f] !== version.content.files?.[f]);
        return data({ ok: true, against: current ? `v${current.meta.version} (${current.source})` : "nothing", diff: compactDiff(lineDiff(before, after)), changedFiles: files }, { headers });
      }
      case "evaluate": {
        const skill = catalog.get(body.slug);
        if (!skill) return data({ error: "Skill not found." }, { status: 404, headers });
        const [{ evaluateSkill, saveSkillEvaluation }, { createGateway }] = await Promise.all([
          import("../../ai/skills/evaluate.server"), import("../../ai/server/runtime.server")]);
        const evaluation = await evaluateSkill(createGateway(store), skill, body.task, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(10 * 60_000)]) });
        await saveSkillEvaluation(supabase, evaluation);
        return data({ ok: true, evaluation }, { headers });
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return data({ error: message.slice(0, 1000) }, { status: error instanceof SkillFormatError ? 422 : 500, headers });
  }
}

async function post<T = Record<string, unknown>>(body: unknown): Promise<T> {
  const response = await fetch("/admin/ai-skills-api", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) });
  const payload = await response.json().catch(() => null);
  if (!payload || typeof payload !== "object") throw new Error(`Unexpected response from the server (${response.status}); reload the page and try again.`);
  if (!response.ok) throw new Error(payload.error ?? `Request failed (${response.status}).`);
  return payload as T;
}

function download(filename: string, base64: string) {
  if (typeof base64 !== "string" || !base64) throw new Error("The export returned no archive.");
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type Viewed = { key: string; label: string; files: Record<string, string>; file: string };

/** SKILL.md and every reference file, one at a time, with line numbers. */
function SkillViewer({ viewed, onFile, onClose }: { viewed: Viewed; onFile: (file: string) => void; onClose: () => void }) {
  const text = viewed.files[viewed.file] ?? "";
  const lines = text.split("\n");
  return <div className="rounded border border-border">
    <div className="flex flex-wrap items-center gap-1 border-b border-border px-2 py-1">
      <span className="mr-2 font-medium">{viewed.label}</span>
      {Object.keys(viewed.files).map((file) => <button key={file} onClick={() => onFile(file)} aria-pressed={file === viewed.file}
        className={"rounded px-2 py-0.5 font-mono text-[11px] " + (file === viewed.file ? "bg-accent/15 text-accent" : "text-muted hover:text-text")}>{file}</button>)}
      <span className="ml-auto text-muted">{lines.length} lines · {text.length.toLocaleString()} chars</span>
      <button className={adminButton + " min-h-6 px-2 text-[11px]"} onClick={() => void navigator.clipboard?.writeText(text)}>Copy</button>
      <button className={adminButton + " min-h-6 px-2 text-[11px]"} onClick={onClose}>Close</button>
    </div>
    <pre className="max-h-[32rem] overflow-auto p-2 text-[11px] leading-snug"><code>{lines.map((line, i) =>
      <div key={i} className="flex"><span className="w-10 shrink-0 select-none pr-2 text-right text-muted/70">{i + 1}</span><span className="whitespace-pre-wrap break-words">{line}</span></div>)}</code></pre>
  </div>;
}

type Diff = { against: string; diff: ({ kind: "same" | "add" | "remove"; text: string } | { kind: "skip"; count: number })[]; changedFiles: string[] };

export default function SkillsAdministration({ loaderData }: Route.ComponentProps) {
  const { skills, versions, evaluations, available } = loaderData;
  const revalidator = useRevalidator();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ error?: string; ok?: string } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [diffs, setDiffs] = useState<Record<string, Diff>>({});
  const [task, setTask] = useState("");
  const [result, setResult] = useState<SkillEvaluation | null>(null);
  const [viewed, setViewed] = useState<Viewed | null>(null);
  const view = (key: string, slug: string, versionId: string | null) => run<{ label: string; files: Record<string, string> }>("view:" + key,
    { intent: "view", slug, versionId }, "Loaded.", (p) => setViewed({ key, label: `${slug} · ${p.label}`, files: p.files, file: "SKILL.md" }));
  const run = async <T,>(key: string, body: unknown, ok: string, after?: (payload: T) => void) => {
    setBusy(key); setMessage(null);
    try { const payload = await post<T>(body); after?.(payload); setMessage({ ok }); revalidator.revalidate(); }
    catch (e) { setMessage({ error: e instanceof Error ? e.message : String(e) }); } finally { setBusy(null); }
  };
  const importFile = async (file: File) => {
    const buffer = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (let i = 0; i < buffer.length; i += 0x8000) binary += String.fromCharCode(...buffer.subarray(i, i + 0x8000));
    await run("import", { intent: "import", filename: file.name, base64: btoa(binary) }, "Imported as a pending version. Review and approve it below.");
  };
  const pending = versions.filter((v) => v.status === "pending");

  return <section className={adminPage}>
    <PageHeading title="Agent Skills" description="Versioned expertise the AI loads for each task (open Agent Skills format: SKILL.md with references). New and AI-proposed versions stay pending until you approve and activate them; built-in versions can always be restored."
      actions={<label className={adminPrimary + " cursor-pointer"}>Import skill (.zip or SKILL.md)
        <input type="file" accept=".zip,.md" className="sr-only" disabled={!!busy || !available} onChange={(e) => { const f = e.target.files?.[0]; if (f) void importFile(f); e.target.value = ""; }} /></label>} />
    {!available && <Notice>Skill management requires migration 20261210100000. Built-in skills are active meanwhile.</Notice>}
    {message?.error && <Notice>{message.error}</Notice>}
    {message?.ok && <p role="status" className="mb-3 text-sm text-accent">{message.ok}</p>}
    {pending.length > 0 && <p className="mb-3 text-sm"><Status tone="warning">{pending.length} pending</Status> version(s) await review.</p>}

    <div className={adminSurface + " overflow-x-auto"}>
      <table className="w-full text-sm">
        <thead><tr className="border-b border-border text-left text-xs text-muted"><th className="px-3 py-2">Skill</th><th>Active</th><th>Stages</th><th>Uses (30 d)</th><th>Enabled</th><th /></tr></thead>
        <tbody>{skills.map((skill) => {
          const mine = versions.filter((v) => v.slug === skill.slug);
          const evals = evaluations.filter((e) => e.slug === skill.slug).slice(0, 3);
          return [<tr key={skill.slug} className="border-b border-border/60 align-top">
            <td className="min-w-64 max-w-xl px-3 py-2"><p className="font-mono text-xs font-semibold">{skill.slug}</p><p className="mt-0.5 line-clamp-3 text-xs text-muted" title={skill.description}>{skill.description}</p></td>
            <td className="py-2 text-xs">v{skill.version} <Status tone={skill.source === "builtin" ? "neutral" : "positive"}>{skill.source}</Status></td>
            <td className="py-2 text-xs text-muted">{skill.stages.join(", ")}</td>
            <td className="py-2 text-xs tabular-nums">{skill.uses}</td>
            <td className="py-2"><input type="checkbox" checked={skill.enabled} disabled={!!busy || !available} aria-label={"Enable " + skill.slug}
              onChange={(e) => run("enable:" + skill.slug, { intent: "enable", slug: skill.slug, enabled: e.target.checked }, "Updated.")} /></td>
            <td className="py-2 pr-3 text-right"><button className={adminButton + " min-h-7 px-2 text-xs"} aria-expanded={open === skill.slug}
              onClick={() => setOpen(open === skill.slug ? null : skill.slug)}>{mine.some((v) => v.status === "pending") ? "Review" : "Details"}</button></td>
          </tr>,
          open === skill.slug && <tr key={skill.slug + ":detail"} className="border-b border-border/60 bg-page/40"><td colSpan={6} className="space-y-3 p-3 text-xs">
            <div className="flex flex-wrap gap-2">
              <button className={adminButton + " min-h-7 px-2 text-xs"} disabled={!!busy} onClick={() => view(skill.slug, skill.slug, null)}>View SKILL.md and files</button>
              <button className={adminButton + " min-h-7 px-2 text-xs"} disabled={!!busy} onClick={() => run<{ filename: string; base64: string }>("export:" + skill.slug,
                { intent: "export", slug: skill.slug, versionId: null }, "Exported.", (p) => download(p.filename, p.base64))}>Export active (.zip)</button>
              {skill.activeVersionId && skill.builtin && <button className={adminButton + " min-h-7 px-2 text-xs"} disabled={!!busy}
                onClick={() => run("rollback:" + skill.slug, { intent: "activate", slug: skill.slug, versionId: null }, "Restored the built-in version.")}>Roll back to built-in</button>}
              {skill.files.length > 0 && <span className="self-center text-muted">Files: {skill.files.join(", ")}</span>}
            </div>
            <table className="w-full"><thead><tr className="text-left text-muted"><th className="py-1">Version</th><th>Origin</th><th>Status</th><th>Change note</th><th>Created</th><th /></tr></thead>
              <tbody>{mine.map((v) => <tr key={v.id} className="border-t border-border/40 align-top">
                <td className="py-1.5 font-mono">v{v.version}{v.id === skill.activeVersionId && <span className="ml-1 text-accent">(active)</span>}</td>
                <td>{v.origin}</td>
                <td><Status tone={v.status === "approved" ? "positive" : v.status === "pending" ? "warning" : "neutral"}>{v.status}</Status>
                  {v.decisionNote && <p className="mt-0.5 text-muted">{v.decisionNote}</p>}</td>
                <td className="max-w-md whitespace-pre-wrap">{v.changeNote}</td>
                <td className="text-muted">{formatDate(v.createdAt)}</td>
                <td className="space-y-1 py-1.5 text-right">
                  <div className="flex flex-wrap justify-end gap-1">
                    <button className={adminButton + " min-h-7 px-2 text-xs"} disabled={!!busy} onClick={() => view(v.id, skill.slug, v.id)}>View</button>
                    <button className={adminButton + " min-h-7 px-2 text-xs"} disabled={!!busy} onClick={() => run<Diff>("compare:" + v.id, { intent: "compare", versionId: v.id }, "Compared.",
                      (p) => setDiffs((d) => ({ ...d, [v.id]: p })))}>Compare</button>
                    <button className={adminButton + " min-h-7 px-2 text-xs"} disabled={!!busy} onClick={() => run<{ filename: string; base64: string }>("export:" + v.id,
                      { intent: "export", slug: skill.slug, versionId: v.id }, "Exported.", (p) => download(p.filename, p.base64))}>Export</button>
                    {v.status === "approved" && v.id !== skill.activeVersionId && <button className={adminPrimary + " min-h-7 px-2 text-xs"} disabled={!!busy}
                      onClick={() => run("activate:" + v.id, { intent: "activate", slug: skill.slug, versionId: v.id }, `Activated v${v.version}.`)}>Activate</button>}
                  </div>
                  {v.status === "pending" && <div className="flex flex-wrap justify-end gap-1">
                    <input className={adminInput + " h-7 w-56 py-0 text-xs"} placeholder="Decision note (required to reject)" value={notes[v.id] ?? ""}
                      onChange={(e) => setNotes((n) => ({ ...n, [v.id]: e.target.value }))} aria-label={"Decision note for v" + v.version} />
                    <button className={adminPrimary + " min-h-7 px-2 text-xs"} disabled={!!busy} onClick={() => run("decide:" + v.id,
                      { intent: "decide", versionId: v.id, approved: true, note: notes[v.id] ?? "" }, "Approved. Activate it to use it.")}>Approve</button>
                    <button className={adminButton + " min-h-7 px-2 text-xs"} disabled={!!busy || !(notes[v.id] ?? "").trim()} onClick={() => run("decide:" + v.id,
                      { intent: "decide", versionId: v.id, approved: false, note: notes[v.id] ?? "" }, "Rejected.")}>Reject</button>
                  </div>}
                </td>
              </tr>)}
              {!mine.length && <tr><td colSpan={6} className="py-2 text-muted">Only the built-in version exists.</td></tr>}</tbody></table>
            {viewed && (viewed.key === skill.slug || mine.some((v) => v.id === viewed.key)) &&
              <SkillViewer viewed={viewed} onFile={(file) => setViewed({ ...viewed, file })} onClose={() => setViewed(null)} />}
            {mine.filter((v) => diffs[v.id]).map((v) => <details key={"diff" + v.id} open className="rounded border border-border">
              <summary className="cursor-pointer px-2 py-1">v{v.version} compared with {diffs[v.id].against}{diffs[v.id].changedFiles.length ? ` · changed files: ${diffs[v.id].changedFiles.join(", ")}` : ""}</summary>
              <pre className="max-h-96 overflow-auto p-2 text-[11px] leading-snug">{diffs[v.id].diff.map((line, i) => line.kind === "skip"
                ? <div key={i} className="text-muted">… {line.count} unchanged line(s)</div>
                : <div key={i} className={line.kind === "add" ? "bg-green-500/15" : line.kind === "remove" ? "bg-red-500/15" : ""}>{line.kind === "add" ? "+ " : line.kind === "remove" ? "- " : "  "}{line.text}</div>)}</pre>
            </details>)}
            <div className="rounded border border-border p-2">
              <p className="font-medium">Evaluate with and without this skill</p>
              <p className="text-muted">The same model answers your task twice. Code skills are scored by the sandbox check and runtime lint; others by a blind judge.</p>
              <textarea className={adminInput + " mt-1 h-20 text-xs"} value={task} onChange={(e) => setTask(e.target.value)} placeholder="e.g. Write a scene showing water molecules hydrogen-bonding, rotating slowly." aria-label="Evaluation task" />
              <button className={adminButton + " mt-1 min-h-7 px-2 text-xs"} disabled={!!busy || task.trim().length < 10} onClick={() => run<{ evaluation: SkillEvaluation }>("evaluate:" + skill.slug,
                { intent: "evaluate", slug: skill.slug, task }, "Evaluation finished.", (p) => setResult(p.evaluation))}>{busy === "evaluate:" + skill.slug ? "Evaluating… (a few minutes)" : "Run evaluation"}</button>
              {result?.skill === skill.slug && <p className="mt-1">{result.verdict} With: {result.with.score ?? "–"}/10 · without: {result.without.score ?? "–"}/10 · {result.model}
                {result.with.problems.length > 0 && <span className="block text-muted">{result.with.problems.join("; ").slice(0, 400)}</span>}</p>}
              {evals.length > 0 && <ul className="mt-1 text-muted">{evals.map((e, i) => <li key={i}>{formatDate(e.at)} · v{e.version} · {e.model}: with {e.withScore ?? "–"} / without {e.withoutScore ?? "–"} — {e.verdict}</li>)}</ul>}
            </div>
          </td></tr>];
        })}</tbody>
      </table>
    </div>
    <p className="mt-4 text-xs text-muted">The AI can propose new versions (from observed failures and corrections) but cannot approve, activate or enable them. Jobs record the exact skill versions they used. See also <Link className="text-accent underline" to="/admin/creative-standards">Creative Standards</Link>.</p>
  </section>;
}
