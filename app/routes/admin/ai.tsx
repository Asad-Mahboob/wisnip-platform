import { useState } from "react";
import { data, useRevalidator } from "react-router";
import type { Route } from "./+types/ai";
import { effectiveCapabilities, isAvailable, unreliable } from "../../ai/models/router";
import { CAPABILITY_KEYS, MODEL_ROLES } from "../../ai/types";
import { formatDate, formatNumber } from "../../lib/format";
import { adminButton, adminInput, adminPage, adminPrimary, adminSurface, Notice, PageHeading, Status } from "../../components/admin/management-ui";

export async function loader({ request, context }: Route.LoaderArgs) {
  // Loaded on demand so the AI runtime never joins public cold starts.
  const [{ requireAiAccess }, { providerConnection }] = await Promise.all([
    import("../../ai/server/policy.server"), import("../../ai/server/runtime.server")]);
  const { store, headers, supabase, user } = await requireAiAccess(request, context);
  headers.set("Cache-Control", "private, no-store");
  const [providers, models, jobs, usage] = await Promise.all([store.listProviders(), store.listModels(), store.listJobs({ limit: 30 }),
    supabase.rpc("ai_usage_summary", { p_days: 7 })]);
  return data({
    providers: providers.map((p) => ({ id: p.id, label: p.label, baseUrl: p.baseUrl, apiKeyEnv: p.apiKeyEnv, enabled: p.enabled, configured: !!providerConnection(p) })),
    models: models.map((m) => ({ id: m.id, model: m.model, providerId: m.providerId, enabled: m.enabled, roles: m.roles, priority: m.priority,
      available: isAvailable(m), capabilities: effectiveCapabilities(m), latencyMs: m.probe.latencyMs ?? null, error: m.probe.error ?? null, probedAt: m.probe.probedAt ?? null,
      reliability: m.reliability ?? null, unreliable: unreliable(m) })),
    jobs: jobs.map((j) => ({ id: j.id, kind: j.kind, mode: j.mode, status: j.status, title: j.title, createdAt: j.createdAt, attempts: j.attempts,
      mine: j.ownerId === user.id, usage: j.usage as { budget?: { modelCalls?: number; toolCalls?: number; promptTokens?: number; completionTokens?: number } } })),
    usage: (usage.data ?? []) as { model: string; calls: number; errors: number; rate_limited: number; avg_latency_ms: number }[],
  }, { headers });
}

async function call(body: unknown) {
  const response = await fetch("/admin/ai-api", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error ?? `Request failed (${response.status}).`);
  return payload;
}

export default function AiAdministration({ loaderData }: Route.ComponentProps) {
  const { providers, models, jobs, usage } = loaderData;
  const revalidator = useRevalidator();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ error?: string; ok?: string } | null>(null);
  const run = async (key: string, body: unknown, ok: string) => {
    setBusy(key); setMessage(null);
    try { await call(body); setMessage({ ok }); revalidator.revalidate(); }
    catch (e) { setMessage({ error: e instanceof Error ? e.message : String(e) }); } finally { setBusy(null); }
  };
  const probeAll = async () => {
    for (const model of models.filter((m) => m.enabled)) await run("probe:" + model.id, { intent: "probe", modelId: model.id }, "Probes finished.");
  };
  const usageFor = (model: string) => usage.find((u) => u.model === model);
  return <section className={adminPage}>
    <PageHeading title="AI administration" description="Providers, measured model capabilities, routing and jobs. Availability, vision, structured output and tool use come from probes, never assumptions."
      actions={<div className="flex gap-2"><button className={adminButton} disabled={!!busy} onClick={() => run("sync", { intent: "sync-models" }, "Model list synchronised.")}>Discover models</button>
        <button className={adminPrimary} disabled={!!busy || !models.length} onClick={probeAll}>Probe enabled models</button></div>} />
    {message?.error && <Notice>{message.error}</Notice>}
    {message?.ok && <p role="status" className="mb-3 text-sm text-accent">{message.ok}</p>}

    <div className="mb-5 grid gap-3 md:grid-cols-2">{providers.map((p) => <div key={p.id} className={adminSurface + " p-4 text-sm"}>
      <p className="flex items-center justify-between font-semibold">{p.label}<Status tone={p.configured ? "positive" : "warning"}>{p.configured ? "Credential configured" : "No credential"}</Status></p>
      <p className="mt-1 text-xs text-muted">{p.baseUrl} · key from server environment variable <code>{p.apiKeyEnv}</code> (never stored or shown)</p>
    </div>)}</div>

    <div className={adminSurface + " mb-5 overflow-x-auto"}>
      <table className="w-full text-sm"><caption className="p-3 text-left font-semibold">Models ({models.filter((m) => m.available).length} available of {models.length})</caption>
        <thead><tr className="border-y border-border text-left text-xs text-muted"><th className="px-3 py-2">Model</th><th className="px-2">Measured capabilities</th><th className="px-2">Roles</th><th className="px-2">Priority</th><th className="px-2">7-day calls</th><th className="px-2">Reliability (30 d)</th><th className="px-2">Last probe</th><th /></tr></thead>
        <tbody>{models.map((m) => { const u = usageFor(m.model);
          return <tr key={m.id} className="border-b border-border/60 align-top last:border-0">
            <td className="w-64 max-w-64 px-3 py-2"><label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5" checked={m.enabled} disabled={!!busy}
              onChange={(e) => run("enable:" + m.id, { intent: "model", modelId: m.id, enabled: e.target.checked }, "Model updated.")} aria-label={"Enable " + m.model} />
              <span className="min-w-0" title={m.model}>{m.model.includes("/") && <span className="block text-[11px] text-muted">{m.model.split("/")[0]}</span>}
                <span className="block break-words font-mono text-xs font-medium">{m.model.split("/").slice(1).join("/") || m.model}</span></span></label>
              {!m.available && m.enabled && <p className="mt-1 text-xs text-amber-600">{m.error ?? "Not probed yet"}</p>}</td>
            <td className="w-40 px-2 py-2"><ul className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[11px]">{CAPABILITY_KEYS.map((key) => <li key={key}
              className={m.capabilities[key] ? "" : "text-muted"} title={m.capabilities[key] ? `${key}: measured` : `${key}: not measured or failed`}>
              <span aria-hidden className={m.capabilities[key] ? "text-accent" : ""}>{m.capabilities[key] ? "✓" : "–"}</span> {key}</li>)}</ul></td>
            <td className="w-56 px-2 py-2"><div className="flex flex-wrap gap-1" role="group" aria-label={"Roles for " + m.model}>{MODEL_ROLES.map((role) => {
              const on = m.roles.includes(role);
              return <button key={role} type="button" aria-pressed={on} disabled={!!busy}
                className={"rounded-full border px-2 py-0.5 text-[11px] " + (on ? "border-accent bg-accent/15 text-text" : "border-border text-muted hover:text-text")}
                onClick={() => run("roles:" + m.id, { intent: "model", modelId: m.id, roles: on ? m.roles.filter((r) => r !== role) : [...m.roles, role] }, "Roles updated.")}>{role}</button>; })}</div></td>
            <td className="px-2 py-2"><input type="number" className={adminInput + " w-20"} defaultValue={m.priority} min={0} max={10000} aria-label={"Priority for " + m.model}
              onBlur={(e) => Number(e.target.value) !== m.priority && run("priority:" + m.id, { intent: "model", modelId: m.id, priority: Number(e.target.value) }, "Priority updated.")} /></td>
            <td className="whitespace-nowrap px-2 py-2 text-xs tabular-nums">{u ? `${formatNumber(u.calls)} · ${u.errors} err · ${u.avg_latency_ms} ms` : "—"}</td>
            <td className="min-w-48 px-2 py-2 text-xs">{m.reliability ? <>
              <span className={m.unreliable ? "text-amber-600" : ""}>{m.reliability.calls} calls · {m.reliability.failures} failed · {m.reliability.timeouts} timeouts{m.unreliable ? " (demoted)" : ""}</span>
              {Object.entries(m.reliability.roles).map(([role, r]) => r && <span key={role} className="block text-muted">{role}: {Math.round(r.passRate * 100)}% of {r.samples}{r.firstTokenMs !== null ? ` · first token ${(r.firstTokenMs / 1000).toFixed(1)} s` : ""}</span>)}
            </> : <span className="text-muted">—</span>}</td>
            <td className="whitespace-nowrap px-2 py-2 text-xs text-muted">{m.latencyMs ? `${Math.round(m.latencyMs)} ms · ` : ""}{formatDate(m.probedAt)}</td>
            <td className="py-2 pr-3"><div className="flex flex-col gap-1"><button className={adminButton + " min-h-7 px-2 text-xs"} disabled={!!busy}
              onClick={() => run("probe:" + m.id, { intent: "probe", modelId: m.id }, `Probed ${m.model}.`)}>{busy === "probe:" + m.id ? "Probing…" : "Probe"}</button>
              <button className={adminButton + " min-h-7 px-2 text-xs"} disabled={!!busy || !m.available} title="Run the complete measured Wisnip task suite; results feed routing"
                onClick={() => run("bench:" + m.id, { intent: "benchmark", modelIds: [m.id] }, `Benchmarked ${m.model}.`)}>{busy === "bench:" + m.id ? "Benchmarking… (minutes)" : "Benchmark"}</button></div></td>
          </tr>; })}
          {!models.length && <tr><td colSpan={8} className="px-3 py-4 text-muted">No models yet. Use “Discover models” to list the provider's models, then probe them.</td></tr>}</tbody>
      </table>
      <p className="border-t border-border p-3 text-xs text-muted">Routing picks the enabled, available model that satisfies each request's measured requirements, preferring matching roles, then models not measured as unreliable (most recent calls failing), then lower priority numbers, then benchmark pass rate for the task type, then size and latency. Failed models cool down and requests fall back automatically. Per-model timeouts and streaming settings live in the model's config.</p>
    </div>

    <div className={adminSurface + " overflow-x-auto"}>
      <table className="w-full text-sm"><caption className="p-3 text-left font-semibold">Recent jobs</caption>
        <thead><tr className="border-y border-border text-left text-xs text-muted"><th className="px-3 py-2">Job</th><th>Kind</th><th>Status</th><th>Usage</th><th>Created</th><th /></tr></thead>
        <tbody>{jobs.map((j) => <tr key={j.id} className="border-b border-border/60 last:border-0">
          <td className="max-w-xs truncate px-3 py-2" title={j.title}>{j.title}</td><td className="text-xs">{j.kind} · {j.mode}</td>
          <td><Status tone={j.status === "succeeded" ? "positive" : ["failed", "waiting_approval", "waiting_for_worker", "incomplete", "paused"].includes(j.status) ? "warning" : "neutral"}>{j.status.replace(/_/g, " ")}</Status></td>
          <td className="text-xs tabular-nums">{j.usage.budget ? `${j.usage.budget.modelCalls ?? 0} calls · ${formatNumber((j.usage.budget.promptTokens ?? 0) + (j.usage.budget.completionTokens ?? 0))} tokens` : "—"}</td>
          <td className="text-xs text-muted">{formatDate(j.createdAt)}</td>
          <td className="pr-3"><div className="flex justify-end gap-1">
            {j.mine && ["paused", "incomplete", "waiting_for_worker"].includes(j.status) &&
              <button className={adminPrimary + " min-h-7 px-2 text-xs"} disabled={!!busy} onClick={() => run("resume:" + j.id, { intent: "resume", jobId: j.id, extendMinutes: j.status === "incomplete" ? 15 : 0 },
                "Resumed from the last checkpoint.")}>{j.status === "incomplete" ? "Resume +15 min" : "Resume"}</button>}
            {j.mine && ["queued", "running", "waiting_approval", "waiting_for_worker", "paused", "incomplete"].includes(j.status) &&
              <button className={adminButton + " min-h-7 px-2 text-xs"} disabled={!!busy} onClick={() => run("cancel:" + j.id, { intent: "cancel", jobId: j.id }, "Cancellation requested.")}>Cancel</button>}</div></td>
        </tr>)}</tbody></table>
    </div>
    <p className="mt-4 text-xs text-muted">Budgets are set in <a className="text-accent underline" href="/admin/configuration">Configuration</a>; every AI action is in the <a className="text-accent underline" href="/admin/audit?source=ai">audit log</a>.</p>
  </section>;
}
