import { existsSync } from "node:fs";
import { data } from "react-router";
import type { Route } from "./+types/system";
import { requireAdmin } from "../../lib/admin.server";
import { schemaMissing } from "../../lib/admin-ops.server";
import { formatBytes } from "../../lib/format";
import { adminPage, adminSurface, PageHeading, Status } from "../../components/admin/management-ui";

type Check = { name: string; ok: boolean | null; detail: string };

export async function loader({ request, context }: Route.LoaderArgs) {
  const { supabase, headers, user } = await requireAdmin(request, context);
  headers.set("Cache-Control", "private, no-store");
  const started = performance.now();
  const ping = await supabase.from("productions").select("id", { head: true, count: "exact" }).limit(1);
  const latency = Math.round(performance.now() - started);
  const probes = await Promise.all([
    ["Authority and audit", supabase.rpc("public_platform_status")],
    ["Revision lifecycle", supabase.from("studio_autosaves").select("production_id", { head: true }).limit(1)],
    ["AI orchestration", supabase.from("ai_models").select("id", { head: true }).limit(1)],
    ["Database management", supabase.from("wisnip_cleanup_runs").select("id", { head: true }).limit(1)],
    ["Cluster moderation", supabase.rpc("admin_moderation_queue", { p_limit: 1 })],
  ].map(async ([name, query]) => {
    const { error } = await (query as PromiseLike<{ error: { code?: string } | null }>);
    return { name: name as string, ok: !error, detail: !error ? "Applied" : schemaMissing(error) ? "Not applied" : "Error " + (error.code ?? "") } satisfies Check;
  }));
  const file = (name: string) => {
    const value = process.env[name];
    return { name, ok: value ? existsSync(value) : null, detail: value ? (existsSync(value) ? "Configured" : "Path not found") : "Not configured" } satisfies Check;
  };
  const environment: Check[] = [
    { name: "AI provider credential (NVIDIA_API_KEY)", ok: !!process.env.NVIDIA_API_KEY || null, detail: process.env.NVIDIA_API_KEY ? "Configured (value hidden)" : "Not configured" },
    file("WISNIP_EXPORT_CHROMIUM"), file("WISNIP_EXPORT_FFMPEG"), file("WISNIP_EXPORT_FFPROBE"),
  ];
  let runtime: { workerId: string; active: string[]; queued: string[]; credential: boolean } | null = null;
  try {
    const [{ aiRuntime }, { hasCredential }] = await Promise.all([import("../../ai/server/runtime.server"), import("../../ai/jobs/credentials.server")]);
    const runner = aiRuntime().runner;
    runtime = { workerId: runner.workerId, active: runner.activeJobs, queued: runner.queuedJobs, credential: hasCredential(user.id) };
  } catch { runtime = null; }
  const status = await supabase.rpc("public_platform_status");
  const memory = process.memoryUsage();
  return data({
    database: { ok: !ping.error, latency, detail: ping.error ? "Unreachable or denied" : `${latency} ms round trip` },
    migrations: probes, environment, runtime,
    maintenance: (status.data as { maintenance?: boolean } | null)?.maintenance ?? null,
    process: { node: process.version, uptime: Math.round(process.uptime()), rss: memory.rss, heap: memory.heapUsed, platform: process.platform },
  }, { headers });
}

function Row({ check }: { check: Check }) {
  return <li className="flex items-center justify-between gap-3 py-2 text-sm"><span>{check.name}</span>
    <Status tone={check.ok ? "positive" : check.ok === null ? "neutral" : "warning"}>{check.detail}</Status></li>;
}

export default function System({ loaderData }: Route.ComponentProps) {
  const { database, migrations, environment, runtime, maintenance, process } = loaderData;
  const hours = Math.floor(process.uptime / 3600);
  return <section className={adminPage}>
    <PageHeading title="System health" description="Live checks of the database, migrations, render workers and the AI job runtime. Secrets are never displayed." />
    <div className="grid gap-4 lg:grid-cols-2">
      <div className={adminSurface + " p-4"}><h2 className="mb-1 font-semibold">Platform</h2><ul className="divide-y divide-border">
        <Row check={{ name: "Database", ok: database.ok, detail: database.detail }} />
        <Row check={{ name: "Public site", ok: maintenance === null ? null : !maintenance, detail: maintenance === null ? "Unknown" : maintenance ? "Maintenance mode" : "Live" }} />
      </ul></div>
      <div className={adminSurface + " p-4"}><h2 className="mb-1 font-semibold">Migrations</h2><ul className="divide-y divide-border">{migrations.map((check) => <Row key={check.name} check={check} />)}</ul></div>
      <div className={adminSurface + " p-4"}><h2 className="mb-1 font-semibold">Workers and credentials</h2><ul className="divide-y divide-border">{environment.map((check) => <Row key={check.name} check={check} />)}</ul></div>
      <div className={adminSurface + " p-4"}><h2 className="mb-1 font-semibold">AI runtime (this server)</h2>
        {runtime ? <ul className="divide-y divide-border text-sm">
          <li className="flex justify-between py-2"><span>Worker</span><code className="text-xs">{runtime.workerId}</code></li>
          <li className="flex justify-between py-2"><span>Running jobs</span><span>{runtime.active.length}</span></li>
          <li className="flex justify-between py-2"><span>Queued jobs</span><span>{runtime.queued.length}</span></li>
          <Row check={{ name: "Your delegated session", ok: runtime.credential, detail: runtime.credential ? "Fresh" : "Refreshes when you use the AI panel" }} />
        </ul> : <p className="text-sm text-muted">The AI runtime is not loaded.</p>}</div>
      <div className={adminSurface + " p-4 lg:col-span-2"}><h2 className="mb-1 font-semibold">Process</h2>
        <p className="text-sm text-muted">Node {process.node} on {process.platform} · up {hours} h {Math.floor((process.uptime % 3600) / 60)} min · memory {formatBytes(process.rss)} (heap {formatBytes(process.heap)})</p></div>
    </div>
  </section>;
}
