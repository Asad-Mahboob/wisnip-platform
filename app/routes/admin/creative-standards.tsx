import { useState } from "react";
import { data, Link, useRevalidator, useSearchParams } from "react-router";
import { z } from "zod";
import type { Route } from "./+types/creative-standards";
import { decideReference, getReference, proposeReference, type ReferenceKind, type ReferenceStatus } from "../../ai/creative/references.server";
// The AI runtime loads on demand so it never joins public cold starts.
const requireAiAccess: typeof import("../../ai/server/policy.server").requireAiAccess = async (...args) =>
  (await import("../../ai/server/policy.server")).requireAiAccess(...args);
import { loadWorkingProduction } from "../../production/service.server";
import { formatDate } from "../../lib/format";
import { validatedMutationOrigin } from "../../lib/request-origin.server";
import { adminButton, adminInput, adminPage, adminPrimary, adminSurface, Notice, PageHeading, Status } from "../../components/admin/management-ui";

const KINDS = ["production", "scene", "resource", "frames", "direction", "pattern", "convention", "feedback", "correction"] as const;
const STATUSES = ["candidate", "approved", "rejected"] as const;

export async function loader({ request, context }: Route.LoaderArgs) {
  const { supabase, headers } = await requireAiAccess(request, context);
  headers.set("Cache-Control", "private, no-store");
  const url = new URL(request.url);
  const status = (STATUSES as readonly string[]).includes(url.searchParams.get("status") ?? "") ? url.searchParams.get("status") as ReferenceStatus : null;
  let query = supabase.from("creative_references").select("id,kind,status,origin,title,summary,subjects,styles,techniques,production_id,scene_id,decision_note,created_at,decided_at")
    .order("created_at", { ascending: false }).limit(200);
  if (status) query = query.eq("status", status);
  const { data: rows, error } = await query;
  const counts = await supabase.from("creative_references").select("status").limit(5000);
  const tally = Object.fromEntries(STATUSES.map((s) => [s, ((counts.data ?? []) as { status: string }[]).filter((r) => r.status === s).length]));
  return data({ available: !error, rows: (rows ?? []) as { id: string; kind: ReferenceKind; status: ReferenceStatus; origin: "human" | "ai"; title: string; summary: string;
    subjects: string[]; styles: string[]; techniques: string[]; production_id: string | null; scene_id: string | null; decision_note: string; created_at: string; decided_at: string | null }[],
    tally, status }, { headers });
}

const list = z.string().max(400).transform((v) => v.split(",").map((x) => x.trim()).filter(Boolean).slice(0, 20));
const intents = z.discriminatedUnion("intent", [
  z.strictObject({ intent: z.literal("decide"), id: z.uuid(), status: z.enum(STATUSES), note: z.string().max(2000).default("") }),
  z.strictObject({ intent: z.literal("detail"), id: z.uuid() }),
  z.strictObject({ intent: z.literal("add"), kind: z.enum(KINDS), title: z.string().trim().min(3).max(200), summary: z.string().max(4000).default(""),
    subjects: list, styles: list, techniques: list, productionId: z.uuid().optional(), sceneId: z.string().max(100).optional(), notes: z.string().max(8000).default("") }),
]);

export async function action({ request, context }: Route.ActionArgs) {
  const { supabase, headers, store } = await requireAiAccess(request, context);
  if (!validatedMutationOrigin(request)) return data({ error: "Invalid request origin." }, { status: 403, headers });
  const parsed = intents.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return data({ error: "Invalid request: " + parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")} ${i.message}`).join("; ") }, { status: 400, headers });
  const body = parsed.data;
  try {
    switch (body.intent) {
      case "decide":
        if (body.status === "rejected" && body.note.trim().length < 3) return data({ error: "Give a reason for the rejection; it teaches the AI what to avoid." }, { status: 400, headers });
        await decideReference(supabase, body.id, body.status, body.note);
        return data({ ok: true }, { headers });
      case "detail":
        return data({ ok: true, reference: await getReference(supabase, body.id) }, { headers });
      case "add": {
        // Scene and production references carry their exact code from the saved production, so they can be learned from.
        let content: Record<string, unknown> = { notes: body.notes };
        if (body.productionId) {
          const working = await loadWorkingProduction(supabase, body.productionId);
          if (!working) return data({ error: "Production not found." }, { status: 404, headers });
          const scene = body.sceneId ? working.production.scenes.find((s) => s.id === body.sceneId || s.name === body.sceneId) : undefined;
          if (body.sceneId && !scene) return data({ error: "Scene not found in that production." }, { status: 404, headers });
          content = { ...content, productionVersion: working.version, mode: working.production.settings.mode,
            ...(scene ? { code: scene.code?.source ?? "", sceneName: scene.name, durationInFrames: scene.durationInFrames } :
              { scenes: working.production.scenes.map((s) => ({ name: s.name, technique: s.properties.technique ?? null, seconds: s.durationInFrames / working.production.settings.fps })) }) };
        }
        const id = await proposeReference(supabase, { kind: body.kind, title: body.title, summary: body.summary, subjects: body.subjects, styles: body.styles,
          techniques: body.techniques, productionId: body.productionId, sceneId: body.sceneId, content, origin: "human" });
        await store.audit({ action: "ai.creative.added", targetType: "creative-reference", targetId: id, summary: `Added candidate "${body.title}"` });
        return data({ ok: true, id }, { headers });
      }
    }
  } catch (error) {
    return data({ error: (error instanceof Error ? error.message : String(error)).slice(0, 1000) }, { status: 500, headers });
  }
}

async function post<T = Record<string, unknown>>(body: unknown): Promise<T> {
  const response = await fetch("/admin/creative-standards-api", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) });
  const payload = await response.json().catch(() => null);
  if (!payload || typeof payload !== "object") throw new Error(`Unexpected response from the server (${response.status}); reload the page and try again.`);
  if (!response.ok) throw new Error(payload.error ?? `Request failed (${response.status}).`);
  return payload as T;
}

const empty = { kind: "scene" as (typeof KINDS)[number], title: "", summary: "", subjects: "", styles: "", techniques: "", productionId: "", sceneId: "", notes: "" };

export default function CreativeStandards({ loaderData }: Route.ComponentProps) {
  const { rows, tally, status, available } = loaderData;
  const [, setSearch] = useSearchParams();
  const revalidator = useRevalidator();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ error?: string; ok?: string } | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);
  const [form, setForm] = useState(empty);
  const run = async <T,>(key: string, body: unknown, ok: string, after?: (p: T) => void) => {
    setBusy(key); setMessage(null);
    try { const p = await post<T>(body); after?.(p); setMessage({ ok }); revalidator.revalidate(); }
    catch (e) { setMessage({ error: e instanceof Error ? e.message : String(e) }); } finally { setBusy(null); }
  };
  const field = (key: keyof typeof empty, label: string, hint?: string) => <label className="grid gap-1 text-xs">{label}
    <input className={adminInput} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} placeholder={hint} /></label>;

  return <section className={adminPage}>
    <PageHeading title="Creative Standards" description="Human-approved productions, scenes, patterns and corrections that guide AI generation. Approved standards are retrieved as examples; rejected ones (with your reasons) are shown as things to avoid. AI proposals stay candidates until you decide." />
    {!available && <Notice>The Creative Standards registry requires migration 20261210100000.</Notice>}
    {message?.error && <Notice>{message.error}</Notice>}
    {message?.ok && <p role="status" className="mb-3 text-sm text-accent">{message.ok}</p>}

    <nav className="mb-3 flex flex-wrap gap-2 text-sm" aria-label="Filter by status">
      <button className={status === null ? adminPrimary : adminButton} onClick={() => setSearch({})}>All</button>
      {STATUSES.map((s) => <button key={s} className={status === s ? adminPrimary : adminButton} onClick={() => setSearch({ status: s })}>{s} ({tally[s] ?? 0})</button>)}
    </nav>

    <div className={adminSurface + " mb-5 overflow-x-auto"}>
      <table className="w-full text-sm">
        <thead><tr className="border-b border-border text-left text-xs text-muted"><th className="px-3 py-2">Reference</th><th>Kind</th><th>Origin</th><th>Status</th><th>Tags</th><th>Added</th><th /></tr></thead>
        <tbody>{rows.map((row) => <tr key={row.id} className="border-b border-border/60 align-top last:border-0">
          <td className="max-w-md px-3 py-2"><button className="text-left font-medium hover:underline" onClick={() => run<{ reference: Record<string, unknown> }>("detail:" + row.id,
            { intent: "detail", id: row.id }, "Loaded.", (p) => setDetail(p.reference))}>{row.title}</button>
            <p className="line-clamp-2 text-xs text-muted">{row.summary}</p>
            {row.production_id && <Link className="text-xs text-accent underline" to={`/admin/studio?id=${row.production_id}`}>Open production{row.scene_id ? " (scene)" : ""}</Link>}</td>
          <td className="py-2 text-xs">{row.kind}</td>
          <td className="py-2 text-xs">{row.origin === "ai" ? "AI proposal" : "Human"}</td>
          <td className="py-2"><Status tone={row.status === "approved" ? "positive" : row.status === "candidate" ? "warning" : "neutral"}>{row.status}</Status>
            {row.decision_note && <p className="mt-0.5 max-w-xs text-xs text-muted">{row.decision_note}</p>}</td>
          <td className="py-2 text-xs text-muted">{[...row.subjects, ...row.styles, ...row.techniques].join(", ")}</td>
          <td className="py-2 text-xs text-muted">{formatDate(row.created_at)}</td>
          <td className="py-2 pr-3"><div className="flex flex-col items-end gap-1">
            <input className={adminInput + " h-7 w-52 py-0 text-xs"} placeholder="Why (required to reject)" value={notes[row.id] ?? ""} aria-label={"Decision note for " + row.title}
              onChange={(e) => setNotes((n) => ({ ...n, [row.id]: e.target.value }))} />
            <div className="flex gap-1">
              {row.status !== "approved" && <button className={adminPrimary + " min-h-7 px-2 text-xs"} disabled={!!busy}
                onClick={() => run("decide:" + row.id, { intent: "decide", id: row.id, status: "approved", note: notes[row.id] ?? "" }, "Approved as a standard.")}>Approve</button>}
              {row.status !== "rejected" && <button className={adminButton + " min-h-7 px-2 text-xs"} disabled={!!busy || (notes[row.id] ?? "").trim().length < 3}
                onClick={() => run("decide:" + row.id, { intent: "decide", id: row.id, status: "rejected", note: notes[row.id] ?? "" }, "Rejected.")}>Reject</button>}
            </div></div></td>
        </tr>)}
        {!rows.length && <tr><td colSpan={7} className="px-3 py-4 text-muted">No references{status ? ` with status ${status}` : ""} yet.</td></tr>}</tbody>
      </table>
    </div>

    {detail && <div className={adminSurface + " mb-5 p-4 text-sm"}>
      <p className="mb-2 flex items-center justify-between font-semibold">{String(detail.title)}<button className={adminButton + " min-h-7 px-2 text-xs"} onClick={() => setDetail(null)}>Close</button></p>
      <pre className="max-h-[28rem] overflow-auto rounded bg-soft p-2 text-xs">{JSON.stringify({ summary: detail.summary, content: detail.content, evaluation: detail.evaluation, metrics: detail.metrics }, null, 2)}</pre>
    </div>}

    <form className={adminSurface + " grid gap-3 p-4 md:grid-cols-3"} onSubmit={(e) => { e.preventDefault(); void run("add", { intent: "add", ...form,
      productionId: form.productionId || undefined, sceneId: form.sceneId || undefined }, "Added as a candidate. Approve it to make it a standard.", () => setForm(empty)); }}>
      <h2 className="font-semibold md:col-span-3">Add a reference</h2>
      <label className="grid gap-1 text-xs">Kind<select className={adminInput} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as typeof form.kind })}>
        {KINDS.map((k) => <option key={k} value={k}>{k}</option>)}</select></label>
      {field("title", "Title")}
      {field("productionId", "Production id (optional)", "uuid — code is taken from the saved draft")}
      {field("sceneId", "Scene id or name (optional)")}
      {field("subjects", "Subjects", "chemistry, ionic bonding")}
      {field("styles", "Styles", "macro, cinematic, dark")}
      {field("techniques", "Techniques", "three, shader, instancing")}
      <label className="grid gap-1 text-xs md:col-span-2">Summary — what makes it good<textarea className={adminInput + " h-20"} value={form.summary} onChange={(e) => setForm({ ...form, summary: e.target.value })} /></label>
      <label className="grid gap-1 text-xs md:col-span-3">Notes (conventions, corrections, before/after)<textarea className={adminInput + " h-20"} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
      <div className="md:col-span-3"><button type="submit" className={adminPrimary} disabled={!!busy || form.title.trim().length < 3}>Add reference</button></div>
    </form>
  </section>;
}
