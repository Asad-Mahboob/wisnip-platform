import { useEffect, useReducer, useState } from "react";
import { Link } from "react-router";
import { AlertTriangle, Check, KeyRound, CircleDashed, Clock, Loader2, MessageSquarePlus, Pause, Play, RotateCcw, Square, X } from "lucide-react";
import { activityFor, currentActivity, emptyJobView, isSettled, reduceJobEvent, type ApprovalView, type JobView } from "../../ai/events";
import { stableHash } from "../../ai/hash";
import type { AiEvent } from "../../ai/types";
import { adminButton, adminInput, adminPrimary } from "../admin/management-ui";
import { MessageText } from "./message-text";

export type JobSummary = { id: string; kind: string; mode?: string; status: string; title: string; error: string | null; result?: unknown; createdAt?: string };

type Action = { type: "reset" } | { type: "event"; event: AiEvent & { id?: number } };
const reducer = (view: JobView, action: Action) => action.type === "reset" ? emptyJobView() : reduceJobEvent(view, action.event);

/** Subscribes to a job's events. Closes once the job settles so the browser does not reconnect. */
function useJobEvents(jobId: string, generation: number) {
  const [view, dispatch] = useReducer(reducer, undefined, emptyJobView);
  useEffect(() => {
    dispatch({ type: "reset" });
    const source = new EventSource(`/admin/ai-api?view=events&job=${encodeURIComponent(jobId)}`);
    let status: JobView["status"] = "connecting";
    source.onmessage = (message) => {
      try {
        const event = JSON.parse(message.data) as AiEvent;
        dispatch({ type: "event", event: { ...event, id: message.lastEventId ? Number(message.lastEventId) : undefined } });
        if (event.type === "status") {
          status = event.status;
          if (isSettled(event.status) || event.status === "waiting_for_worker") source.close();
        }
      } catch { /* ignore malformed frames */ }
    };
    source.onerror = () => { if (isSettled(status) || status === "waiting_for_worker") source.close(); };
    return () => source.close();
  }, [jobId, generation]);
  return view;
}

async function post(body: unknown) {
  const response = await fetch("/admin/ai-api", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error ?? `Request failed (${response.status}).`);
  return payload;
}

const stageLabels: Record<string, string> = {
  research: "Research", verify: "Fact verification", objectives: "Learning objectives", storyboard: "Narrative and storyboard",
  direction: "Art direction", discover_resources: "Resource discovery", generate_resources: "Resource generation",
  program_scenes: "Scene programming", narration: "Narration and subtitles", score: "Score", assemble: "Assembly",
  render: "Browser render", evaluate: "Evaluation", correct: "Correction", finalize: "Final draft",
};

function StageIcon({ state }: { state: string }) {
  if (state === "done") return <Check size={14} className="text-accent" aria-label="done" />;
  if (state === "failed") return <X size={14} className="text-red-500" aria-label="failed" />;
  if (state === "skipped") return <CircleDashed size={14} className="text-muted" aria-label="skipped" />;
  return <Loader2 size={14} className="animate-spin text-muted" aria-label="running" />;
}

function ApprovalCard({ approval, onDecided }: { approval: ApprovalView; onDecided: () => void }) {
  const [note, setNote] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const destructive = approval.risk === "destructive";
  const decide = async (approved: boolean) => {
    setBusy(true); setError(null);
    try {
      await post({ intent: "decide", approvalId: approval.approvalId, approved, note, argumentsHash: stableHash(approval.arguments) });
      onDecided();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  if (approval.decided) return <p className="text-xs text-muted">{approval.risk === "authority" ? (approval.approved ? "You allowed changes for this request." : "You declined changes for this request.")
    : `${approval.tool}: ${approval.approved ? "approved" : "rejected"}.`}</p>;
  if (approval.risk === "authority") return <div className="rounded-md border border-accent/40 bg-accent/5 p-3 text-sm" role="group" aria-label="Permission to change drafts">
    <p className="flex items-center gap-2 font-medium"><KeyRound size={15} /> Allow changes to drafts?</p>
    <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded bg-soft p-2 text-xs">{String(approval.preview)}</pre>
    <label className="mt-2 grid gap-1 text-xs">Note (optional)<input className={adminInput} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} /></label>
    {error && <p role="alert" className="mt-2 text-xs text-red-500">{error}</p>}
    <div className="mt-3 flex gap-2">
      <button type="button" className={adminPrimary} disabled={busy} onClick={() => decide(true)}>Allow</button>
      <button type="button" className={adminButton} disabled={busy} onClick={() => decide(false)}>Not now</button>
    </div>
  </div>;
  return <div className={`rounded-md border p-3 text-sm ${destructive ? "border-red-500/50 bg-red-500/5" : "border-amber-500/50 bg-amber-500/5"}`} role="group" aria-label={"Approval for " + approval.tool}>
    <p className="flex items-center gap-2 font-medium"><AlertTriangle size={15} /> Approval needed: <code>{approval.tool}</code>
      <span className="text-xs uppercase text-muted">{approval.risk}</span></p>
    <details className="mt-2" open>
      <summary className="cursor-pointer text-xs text-muted">Preview of the change</summary>
      <pre className="mt-1 max-h-96 overflow-auto whitespace-pre-wrap rounded bg-soft p-2 text-xs">{typeof approval.preview === "string" ? approval.preview : JSON.stringify(approval.preview, null, 2)}</pre>
    </details>
    <details className="mt-1">
      <summary className="cursor-pointer text-xs text-muted">Exact arguments</summary>
      <pre className="mt-1 max-h-40 overflow-auto rounded bg-soft p-2 text-xs">{JSON.stringify(approval.arguments, null, 2)}</pre>
    </details>
    <label className="mt-2 grid gap-1 text-xs">Note (optional)<input className={adminInput} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} /></label>
    {destructive && <label className="mt-2 grid gap-1 text-xs">Type <code>{approval.tool}</code> to confirm this destructive action
      <input className={adminInput} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" /></label>}
    {error && <p role="alert" className="mt-2 text-xs text-red-500">{error}</p>}
    <div className="mt-3 flex gap-2">
      <button type="button" className={adminPrimary} disabled={busy || (destructive && confirm !== approval.tool)} onClick={() => decide(true)}>Approve</button>
      <button type="button" className={adminButton} disabled={busy} onClick={() => decide(false)}>Reject</button>
    </div>
  </div>;
}

export function JobCard({ job, onChanged, showText }: { job: JobSummary; onChanged: (newJobId?: string) => void; showText: boolean }) {
  const [generation, setGeneration] = useState(0);
  const view = useJobEvents(job.id, generation);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = view.status === "connecting" ? job.status : view.status;
  const run = async (body: unknown, restart = true) => {
    setBusy(true); setError(null);
    try {
      const result = await post(body);
      if (restart) setGeneration((g) => g + 1);
      onChanged(result.jobId !== job.id ? result.jobId : undefined);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  useEffect(() => { if (view.status === "succeeded" || view.status === "failed" || view.status === "cancelled") onChanged(); },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view.status]);
  const active = status === "queued" || status === "running";
  const production = job.kind === "production";
  const resumable = status === "waiting_for_worker" || status === "paused" || status === "incomplete";
  const [guidance, setGuidance] = useState<string | null>(null);
  const activity = currentActivity(view);

  return <div className="space-y-2 rounded-lg border border-border bg-page/60 p-3 text-sm" aria-live="polite">
    <div className="flex items-center gap-2 text-xs text-muted">
      {active ? <Loader2 size={13} className="animate-spin" /> : status === "succeeded" ? <Check size={13} className="text-accent" />
        : resumable ? <Pause size={13} /> : status === "failed" ? <X size={13} className="text-red-500" /> : <CircleDashed size={13} />}
      <span className="min-w-0 flex-1 truncate">{production ? "Production · " : ""}{status.replace(/_/g, " ")}{view.statusMessage ? " — " + view.statusMessage : ""}</span>
      {view.models.length > 0 && <span className="truncate" title={view.models.join(", ")}>{view.models.at(-1)!.split("/").pop()}</span>}
      {view.retries > 0 && <span title="Provider retries">↻{view.retries}</span>}
    </div>

    {view.plan.length > 0 && <details open={production}><summary className="cursor-pointer text-xs font-medium">Plan ({view.plan.length})</summary>
      <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-xs">{view.plan.map((step, i) => <li key={i}>{step.title}{step.detail && <span className="text-muted"> — {step.detail}</span>}</li>)}</ol></details>}

    {view.stages.length > 0 && <ul className="space-y-1 text-xs" aria-label="Pipeline stages">
      {view.stages.map((stage) => <li key={stage.stage} className="flex items-start gap-2"><StageIcon state={stage.state} />
        <span className="min-w-0"><span className="font-medium">{stageLabels[stage.stage] ?? stage.stage}</span>
          {stage.detail && <span className="text-muted"> · {stage.detail}</span>}</span></li>)}
    </ul>}
    {view.progress && active && <div className="h-1 overflow-hidden rounded bg-soft" role="progressbar" aria-valuemin={0} aria-valuemax={view.progress.total}
      aria-valuenow={view.progress.completed} aria-label={view.progress.label}><div className="h-full bg-accent transition-[width]"
        style={{ width: `${Math.round(100 * view.progress.completed / Math.max(1, view.progress.total))}%` }} /></div>}

    {active && activity && <p className="flex items-center gap-2 text-xs font-medium"><Loader2 size={13} className="animate-spin text-muted" aria-hidden />{activity}…</p>}
    {view.usage && <details className="text-[11px] text-muted"><summary className="cursor-pointer">Live execution statistics</summary>
      <p className="mt-1 tabular-nums">{Math.round(view.usage.elapsedMs / 1000)}s elapsed · {(view.usage.promptTokens + view.usage.completionTokens).toLocaleString()} tokens · {view.usage.modelCalls} model calls · {view.usage.toolCalls} tool calls</p>
    </details>}
    {view.authority && !production && (view.authority.change || view.authority.publish) && <p className="text-[11px] text-muted" title={view.authority.basis.join("; ")}>
      {view.authority.source === "grant" ? "You allowed draft changes for this request." : view.authority.publish ? "Publication requested: each step waits for your approval." : "Draft changes allowed for this request."}</p>}
    {view.tools.length > 0 && <details className="text-xs">
      <summary className="cursor-pointer text-muted">{view.tools.length} step{view.tools.length === 1 ? "" : "s"}
        {view.tools.some((t) => t.state === "failed") ? ` · ${view.tools.filter((t) => t.state === "failed").length} did not succeed` : ""}</summary>
      <ul className="mt-1 space-y-1" aria-label="Steps">
        {view.tools.map((tool) => <li key={tool.callId} className="flex items-start gap-2"><StageIcon state={tool.state === "running" ? "start" : tool.state} />
          <span className="min-w-0"><span className="font-medium">{activityFor(tool.tool)}</span> <code className="text-muted">{tool.tool}</code>{tool.summary && <span className="text-muted"> — {tool.summary.slice(0, 240)}</span>}</span></li>)}
      </ul>
    </details>}

    {view.approvals.map((approval) => <ApprovalCard key={approval.approvalId} approval={approval} onDecided={() => { setGeneration((g) => g + 1); onChanged(); }} />)}

    {view.frames.length > 0 && <div className="grid grid-cols-3 gap-1" aria-label="Rendered frames">
      {view.frames.map((frame) => <figure key={frame.frame}><img src={frame.dataUrl} alt={`Rendered frame ${frame.frame}`} className="w-full rounded border border-border" loading="lazy" />
        <figcaption className="text-[10px] text-muted">frame {frame.frame}</figcaption></figure>)}
    </div>}

    {showText && view.text && <MessageText text={view.text} />}

    {view.result && <div className="rounded-md bg-accent/10 p-2"><p>{view.result.summary}</p>
      <div className="mt-1 flex flex-wrap gap-2">{view.result.links?.map((link) => <Link key={link.href} to={link.href} className="text-accent underline underline-offset-2">{link.label}</Link>)}</div></div>}
    {view.errors.map((e, i) => <p key={i} role="alert" className="text-xs text-red-500">{e.message}</p>)}
    {job.error && status === "failed" && !view.errors.length && <p role="alert" className="text-xs text-red-500">{job.error}</p>}
    {error && <p role="alert" className="text-xs text-red-500">{error}</p>}
    {status === "incomplete" && <p className="text-xs text-muted">The job stopped at its time budget. Completed stages and saved drafts are kept; resuming continues from the last checkpoint.</p>}

    {guidance !== null && <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (guidance.trim()) void run({ intent: "redirect", jobId: job.id, text: guidance }, false).then(() => setGuidance(null)); }}>
      <input className={adminInput + " flex-1"} value={guidance} onChange={(e) => setGuidance(e.target.value)} maxLength={4000} autoFocus
        aria-label="Guidance for the running job" placeholder="e.g. Keep it interactive, no narration" />
      <button type="submit" className={adminPrimary} disabled={busy || !guidance.trim()}>Send</button>
      <button type="button" className={adminButton} onClick={() => setGuidance(null)}>Close</button>
    </form>}

    <div className="flex flex-wrap gap-2">
      {active &&
        <button type="button" className={adminButton} disabled={busy} onClick={() => run({ intent: "pause", jobId: job.id })}
          title="Stop at the next safe point; completed stages are kept"><Pause size={13} /> Pause</button>}
      {active &&
        <button type="button" className={adminButton} disabled={busy} onClick={() => run({ intent: "extend", jobId: job.id, minutes: 15 }, false)}
          title="Add 15 minutes to this job's time budget"><Clock size={13} /> +15 min</button>}
      {active && guidance === null &&
        <button type="button" className={adminButton} disabled={busy} onClick={() => setGuidance("")}><MessageSquarePlus size={13} /> Redirect</button>}
      {resumable &&
        <button type="button" className={adminPrimary} disabled={busy} onClick={() => run({ intent: "resume", jobId: job.id, extendMinutes: status === "incomplete" ? 15 : 0 })}
          title={status === "incomplete" ? "Continue from the last checkpoint with 15 more minutes" : "Continue from the last checkpoint"}>
          <Play size={13} /> {status === "incomplete" ? "Resume (+15 min)" : "Resume"}</button>}
      {(active || status === "waiting_approval" || resumable) &&
        <button type="button" className={adminButton} disabled={busy} onClick={() => run({ intent: "cancel", jobId: job.id })}><Square size={13} /> Cancel</button>}
      {(status === "failed" || status === "cancelled") &&
        <button type="button" className={adminButton} disabled={busy} onClick={() => run({ intent: "retry", jobId: job.id }, false)}><RotateCcw size={13} /> Retry</button>}
    </div>
  </div>;
}
