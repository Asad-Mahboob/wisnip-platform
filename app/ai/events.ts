// Folds a job's event stream into the view the AI panel renders. Pure and client-safe, so a
// reconnecting client rebuilds the same view from replayed events.
import type { AiEvent, ApprovalRisk, JobStatus, ToolRisk } from "./types";

export type ToolView = { callId: string; tool: string; risk: ToolRisk; state: "running" | "done" | "failed"; summary?: string };
export type ApprovalView = { approvalId: string; tool: string; risk: ToolRisk | ApprovalRisk; arguments: unknown; preview: unknown; decided?: boolean; approved?: boolean };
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
  usage?: { elapsedMs: number; activeMs: number; promptTokens: number; completionTokens: number; reasoningTokens?: number; cachedPromptTokens?: number; modelCalls: number; toolCalls: number; currentOperation?: string };
  artifacts: { kind: string; name: string; summary?: string }[];
  frames: { frame: number; dataUrl: string }[];
  plan: { title: string; detail?: string }[];
  result?: { summary: string; links?: { label: string; href: string }[] };
  errors: { message: string; retryable?: boolean }[];
  lastEventId: number;
  /** What the current turn may do (an indicator, not a mode). */
  authority?: { change: boolean; publish: boolean; administer: boolean; approve: boolean; source: string; basis: string[] };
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
    case "usage": next.usage = event; break;
    case "model": if (!view.models.includes(event.model)) next.models = [...view.models, event.model]; break;
    case "retry": next.retries = view.retries + 1; break;
    case "artifact": next.artifacts = [...view.artifacts, { kind: event.kind, name: event.name, summary: event.summary }].slice(-30); break;
    case "frames": next.frames = event.images.slice(0, 12); break;
    case "plan": next.plan = event.steps; break;
    case "authority": next.authority = { change: event.change, publish: event.publish, administer: event.administer, approve: event.approve,
      source: event.source, basis: event.basis }; break;
    case "result": next.result = { summary: event.summary, links: event.links?.filter((link) => link.href.startsWith("/admin")) }; break;
    case "error": next.errors = [...view.errors, { message: event.message, retryable: event.retryable }].slice(-5); break;
  }
  return next;
}

export const isSettled = (status: JobView["status"]) =>
  status === "succeeded" || status === "failed" || status === "cancelled" || status === "waiting_approval" || status === "paused" || status === "incomplete";

/** Plain-language activity for a tool, shown instead of low-level tool names while the AI works. */
const ACTIVITY: [RegExp, string][] = [
  [/^render_production_frames$/, "Rendering frames and looking at them"],
  [/^review_production$/, "Running an independent review"],
  [/^export_production_images$/, "Exporting images"],
  [/^(get_production|get_scene_details|get_studio_state|list_productions|read_source|outline_source|search_source|diff_source|list_revisions)$/, "Inspecting the production"],
  [/^(inspect_narration|sync_narration_timing|set_scene_narration|set_scene_subtitles|update_subtitle_cue|update_audio_clip)$/, "Working on narration and timing"],
  [/^set_scene_score$/, "Composing music"],
  [/^(create_production|add_scene|update_scene|update_layer|add_layer|patch_source|set_production_settings|reorder_scenes|remove_layer|remove_scene)$/, "Implementing the production"],
  [/^(get_creative_direction|set_creative_direction|find_reference_productions|search_creative_references|get_creative_reference)$/, "Developing the creative direction"],
  [/^(start_creative_project|record_creative_work|get_creative_project|attach_creative_project|list_creative_projects)$/, "Updating the creative project memory"],
  [/^record_human_decisions$/, "Recording your approved decisions"],
  [/^(search_library|list_catalogue|get_catalogue_entry|save_catalogue_draft)$/, "Working with the catalogue and Library"],
  [/^(list_skills|load_skill|read_skill_file|get_engine_capabilities)$/, "Consulting specialised knowledge"],
  [/^(publish_catalogue_entry|publish_production_revision)$/, "Preparing publication"],
  [/^request_change_permission$/, "Asking permission to make changes"],
  [/^(platform_analytics|system_diagnostics|preview_cleanup|execute_cleanup|recent_audit_events|set_team_role|set_feature_flag)$/, "Administrative operation"],
  [/^start_production_pipeline$/, "Starting a background production"],
];
export function activityFor(tool: string): string {
  return ACTIVITY.find(([pattern]) => pattern.test(tool))?.[1] ?? "Working";
}

/** The single line that describes what the AI is doing right now. */
export function currentActivity(view: JobView): string | null {
  if (view.approvals.some((a) => !a.decided)) return "Waiting for your decision";
  const running = [...view.tools].reverse().find((t) => t.state === "running");
  if (running) return activityFor(running.tool);
  if (view.status === "running" || view.status === "queued") return view.text ? "Writing" : "Thinking";
  return null;
}
