// Folds a job's event stream into the view the AI panel renders. Pure and client-safe, so a
// reconnecting client rebuilds the same view from replayed events.
import type { AiEvent, JobStatus, ToolRisk } from "./types";

export type ToolView = { callId: string; tool: string; risk: ToolRisk; state: "running" | "done" | "failed"; summary?: string };
export type ApprovalView = { approvalId: string; tool: string; risk: ToolRisk; arguments: unknown; preview: unknown; decided?: boolean; approved?: boolean };
export type StageView = { stage: string; state: "start" | "done" | "skipped" | "failed"; detail?: string };

export type JobView = {
  status: JobStatus | "connecting";
  statusMessage?: string;
  text: string;
  reasoning: string;
  messages: { content: string; model?: string }[];
  tools: ToolView[];
  approvals: ApprovalView[];
  stages: StageView[];
  progress?: { completed: number; total: number; label?: string };
  models: string[];
  retries: number;
  artifacts: { kind: string; name: string; summary?: string }[];
  frames: { frame: number; dataUrl: string }[];
  plan: { title: string; detail?: string }[];
  result?: { summary: string; links?: { label: string; href: string }[] };
  errors: { message: string; retryable?: boolean }[];
  lastEventId: number;
};

export const emptyJobView = (): JobView => ({ status: "connecting", text: "", reasoning: "", messages: [], tools: [], approvals: [], stages: [],
  models: [], retries: 0, artifacts: [], frames: [], plan: [], errors: [], lastEventId: 0 });

export function reduceJobEvent(view: JobView, event: AiEvent & { id?: number }): JobView {
  const next: JobView = { ...view, lastEventId: event.id && event.id > view.lastEventId ? event.id : view.lastEventId };
  switch (event.type) {
    case "status":
      next.status = event.status;
      next.statusMessage = event.message;
      if (event.status === "running" && view.status !== "running") next.reasoning = "";
      break;
    case "delta": next.text = view.text + event.text; break;
    case "reasoning": next.reasoning = (view.reasoning + event.text).slice(-4000); break;
    case "message":
      next.messages = [...view.messages, { content: event.content, model: event.model }];
      next.text = "";
      break;
    case "tool.start":
      next.text = "";
      next.tools = [...view.tools.filter((t) => t.callId !== event.callId), { callId: event.callId, tool: event.tool, risk: event.risk, state: "running" }];
      break;
    case "tool.end":
      next.tools = view.tools.some((t) => t.callId === event.callId)
        ? view.tools.map((t) => t.callId === event.callId ? { ...t, state: event.ok ? "done" : "failed", summary: event.summary } : t)
        : [...view.tools, { callId: event.callId, tool: event.tool, risk: "read", state: event.ok ? "done" : "failed", summary: event.summary }];
      break;
    case "approval":
      if (!view.approvals.some((a) => a.approvalId === event.approvalId))
        next.approvals = [...view.approvals, { approvalId: event.approvalId, tool: event.tool, risk: event.risk, arguments: event.arguments, preview: event.preview }];
      break;
    case "approval.decided":
      next.approvals = view.approvals.map((a) => a.approvalId === event.approvalId ? { ...a, decided: true, approved: event.approved } : a);
      break;
    case "stage": {
      const existing = view.stages.findIndex((s) => s.stage === event.stage);
      const stage = { stage: event.stage, state: event.state, detail: event.detail };
      next.stages = existing < 0 ? [...view.stages, stage] : view.stages.map((s, i) => i === existing ? stage : s);
      break;
    }
    case "progress": next.progress = { completed: event.completed, total: event.total, label: event.label }; break;
    case "model": if (!view.models.includes(event.model)) next.models = [...view.models, event.model]; break;
    case "retry": next.retries = view.retries + 1; break;
    case "artifact": next.artifacts = [...view.artifacts, { kind: event.kind, name: event.name, summary: event.summary }].slice(-30); break;
    case "frames": next.frames = event.images.slice(0, 12); break;
    case "plan": next.plan = event.steps; break;
    case "result": next.result = { summary: event.summary, links: event.links?.filter((link) => link.href.startsWith("/admin")) }; break;
    case "error": next.errors = [...view.errors, { message: event.message, retryable: event.retryable }].slice(-5); break;
  }
  return next;
}

export const isSettled = (status: JobView["status"]) =>
  status === "succeeded" || status === "failed" || status === "cancelled" || status === "waiting_approval" || status === "paused" || status === "incomplete";
