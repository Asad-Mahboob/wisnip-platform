// Durable job runner: worker leases, bounded concurrency, cancellation, approvals and recovery.
// Job state, events and graph checkpoints live in the store, so any worker holding the owner's
// credentials can resume a job from its last checkpoint.
import type { SupabaseClient } from "@supabase/supabase-js";
import { hostname } from "node:os";
import { Budget, BudgetExceeded, normalizeBudget, type BudgetLimits } from "../budget";
import type { ApprovalRequest } from "../graphs/assistant.server";
import { StoreCheckpointSaver } from "../persistence/checkpointer";
import type { AiStore, JobRow } from "../persistence/store";
import { stableHash, type FrameRenderer } from "../tools/registry";
import type { AiEvent, JobKind } from "../types";
import { FINISHED_STATUSES, RESUMABLE_STATUSES, type JobControl } from "../types";

export type JobEnvironment = { store: AiStore; db: SupabaseClient; render?: FrameRenderer };

export type StartJob = (input: { kind: "production"; title: string; input: Record<string, unknown> }) => Promise<{ id: string }>;

export type JobExecution = JobEnvironment & {
  job: JobRow;
  signal: AbortSignal;
  budget: Budget;
  checkpointer: StoreCheckpointSaver;
  emit: (event: AiEvent) => void;
  startJob: StartJob;
  /** Latest administrator guidance for the running job (redirect), newest last. */
  guidance: () => string[];
};

export type ExecutionOutcome =
  | { status: "succeeded"; result: Record<string, unknown> }
  | { status: "interrupted"; request: ApprovalRequest }
  | { status: "incomplete"; result: Record<string, unknown>; reason: string };

export type Executor = (execution: JobExecution) => Promise<ExecutionOutcome>;

export type RunnerOptions = {
  environment: (userId: string) => JobEnvironment;
  executors: Partial<Record<JobKind, Executor>>;
  limits?: (store: AiStore) => Promise<BudgetLimits>;
  isCredentialError?: (error: unknown) => boolean;
  workerId?: string;
  leaseSeconds?: number;
  renewEveryMs?: number;
  flushEveryMs?: number;
};

type Listener = (event: AiEvent) => void;
type Pending = { userId: string; jobId: string };

const transient = new Set(["delta", "reasoning"]);

export class JobRunner {
  readonly workerId: string;
  private active = new Map<string, AbortController>();
  private budgets = new Map<string, Budget>();
  private guidance = new Map<string, string[]>();
  private queue: Pending[] = [];
  private listeners = new Map<string, Set<Listener>>();
  private maxConcurrent = 2;

  constructor(private options: RunnerOptions) {
    this.workerId = options.workerId ?? `${hostname()}:${process.pid}:${crypto.randomUUID().slice(0, 8)}`;
  }

  get activeJobs() { return [...this.active.keys()]; }
  get queuedJobs() { return this.queue.map((item) => item.jobId); }
  isActive(jobId: string) { return this.active.has(jobId); }

  subscribe(jobId: string, listener: Listener): () => void {
    const set = this.listeners.get(jobId) ?? new Set();
    set.add(listener);
    this.listeners.set(jobId, set);
    return () => { set.delete(listener); if (!set.size) this.listeners.delete(jobId); };
  }

  private publish(jobId: string, event: AiEvent) {
    for (const listener of this.listeners.get(jobId) ?? []) {
      try { listener(event); } catch { /* a disconnected stream must not stop the job */ }
    }
  }

  /** Schedules a job. Returns immediately; progress arrives through subscribe() and the store. */
  start(userId: string, jobId: string): void {
    if (this.active.has(jobId) || this.queue.some((item) => item.jobId === jobId)) return;
    this.queue.push({ userId, jobId });
    this.dispatch();
  }

  private dispatch() {
    while (this.active.size < this.maxConcurrent && this.queue.length) {
      const next = this.queue.shift()!;
      const controller = new AbortController();
      this.active.set(next.jobId, controller);
      void this.run(next.userId, next.jobId, controller).finally(() => {
        this.active.delete(next.jobId);
        this.dispatch();
      });
    }
  }

  async cancel(store: AiStore, jobId: string): Promise<void> {
    const job = await store.getJob(jobId);
    if (!job || FINISHED_STATUSES.includes(job.status)) return;
    await store.updateJob(jobId, { cancelRequested: true });
    this.queue = this.queue.filter((item) => item.jobId !== jobId);
    const controller = this.active.get(jobId);
    if (controller) controller.abort(new Error("cancelled"));
    else {
      await store.updateJob(jobId, { status: "cancelled", finishedAt: new Date().toISOString(), leaseOwner: null, leaseExpiresAt: null });
      await store.appendEvents(jobId, [{ type: "status", status: "cancelled" }]);
      this.publish(jobId, { type: "status", status: "cancelled" });
    }
  }

  /** Pauses a job at its next safe point; graph checkpoints keep completed stages. */
  async pause(store: AiStore, jobId: string): Promise<boolean> {
    const job = await store.getJob(jobId);
    if (!job || !["queued", "running", "waiting_for_worker"].includes(job.status)) return false;
    await store.updateJob(jobId, { budget: { ...(job.budget as JobControl), pauseRequested: true } });
    this.queue = this.queue.filter((item) => item.jobId !== jobId);
    const controller = this.active.get(jobId);
    if (controller) controller.abort(new Error("paused"));
    else {
      await store.updateJob(jobId, { status: "paused", leaseOwner: null, leaseExpiresAt: null });
      await store.appendEvents(jobId, [{ type: "status", status: "paused" }]);
      this.publish(jobId, { type: "status", status: "paused" });
    }
    return true;
  }

  /** Adds time to a job's budget; applied immediately when the job runs on this worker, otherwise at its next lease renewal. */
  async extend(store: AiStore, jobId: string, minutes: number): Promise<number> {
    const job = await store.getJob(jobId);
    if (!job || FINISHED_STATUSES.includes(job.status)) throw new Error("This job has finished.");
    const control = job.budget as JobControl;
    const extensionMinutes = Math.min(240, (control.extensionMinutes ?? 0) + Math.max(1, Math.min(120, minutes)));
    await store.updateJob(jobId, { budget: { ...control, extensionMinutes } });
    this.budgets.get(jobId)?.setExtension(extensionMinutes);
    const event: AiEvent = { type: "status", status: job.status, message: `Budget extended by ${minutes} min (total extension ${extensionMinutes} min).` };
    await store.appendEvents(jobId, [event]);
    this.publish(jobId, event);
    return extensionMinutes;
  }

  /** Adds administrator guidance that the running job reads at its next step. */
  async redirect(store: AiStore, jobId: string, text: string): Promise<void> {
    const job = await store.getJob(jobId);
    if (!job || FINISHED_STATUSES.includes(job.status)) throw new Error("This job has finished.");
    const control = job.budget as JobControl;
    const guidance = [...(control.guidance ?? []), { at: new Date().toISOString(), text: text.slice(0, 4000) }].slice(-20);
    await store.updateJob(jobId, { budget: { ...control, guidance } });
    this.guidance.set(jobId, guidance.map((item) => item.text));
    const event: AiEvent = { type: "status", status: job.status, message: "Guidance received: " + text.slice(0, 200) };
    await store.appendEvents(jobId, [event]);
    this.publish(jobId, event);
  }

  /** Resumes a paused, incomplete or orphaned job from its last checkpoint, optionally with more time. */
  async resume(userId: string, store: AiStore, jobId: string, extendMinutes = 0): Promise<void> {
    const job = await store.getJob(jobId);
    if (!job || !RESUMABLE_STATUSES.includes(job.status)) throw new Error("This job cannot be resumed.");
    const control = job.budget as JobControl;
    const extra = job.status === "incomplete" ? Math.max(extendMinutes, 10) : extendMinutes;
    await store.updateJob(jobId, { status: "queued", budget: { ...control, pauseRequested: false,
      extensionMinutes: Math.min(240, (control.extensionMinutes ?? 0) + extra) } });
    await store.appendEvents(jobId, [{ type: "status", status: "queued", message: extra ? `Resumed with ${extra} more minutes.` : "Resumed." }]);
    this.start(userId, jobId);
  }

  /** Re-queues the owner's unfinished jobs whose worker disappeared. */
  async recover(userId: string, store: AiStore): Promise<number> {
    await store.recoverJobs();
    const jobs = (await store.listJobs({ limit: 20, statuses: ["queued", "waiting_for_worker"] }))
      .filter((job) => job.ownerId === userId && !job.cancelRequested);
    for (const job of jobs.reverse()) this.start(userId, job.id);
    return jobs.length;
  }

  private async run(userId: string, jobId: string, controller: AbortController) {
    let environment: JobEnvironment;
    try { environment = this.options.environment(userId); } catch { return; }
    const { store } = environment;
    const leaseSeconds = this.options.leaseSeconds ?? 60;
    let job: JobRow | null;
    try {
      const limits = await (this.options.limits?.(store) ?? Promise.resolve(normalizeBudget({})));
      this.maxConcurrent = limits.maxConcurrentJobs;
      job = await store.claimJob(jobId, this.workerId, leaseSeconds);
      if (!job) return;
      const executor = this.options.executors[job.kind];
      if (!executor) throw new Error(`No executor for ${job.kind} jobs.`);

      const buffer: AiEvent[] = [];
      let flushing = Promise.resolve();
      const flush = () => {
        const batch = buffer.splice(0);
        if (batch.length) flushing = flushing.then(() => store.appendEvents(jobId, batch)).catch((error) => console.warn("AI events not persisted:", error));
        return flushing;
      };
      const emit = (event: AiEvent) => {
        this.publish(jobId, event);
        if (!transient.has(event.type)) buffer.push(event);
      };
      const renewTimer = setInterval(async () => {
        try {
          const current = await store.getJob(jobId);
          const control = (current?.budget ?? {}) as JobControl;
          budget.setExtension(control.extensionMinutes ?? 0);
          if (control.guidance) this.guidance.set(jobId, control.guidance.map((item) => item.text));
          if (current?.cancelRequested) controller.abort(new Error("cancelled"));
          else if (control.pauseRequested) controller.abort(new Error("paused"));
          else if (!(await store.renewLease(jobId, this.workerId, leaseSeconds))) controller.abort(new Error("lease lost"));
        } catch (error) {
          if (this.options.isCredentialError?.(error)) controller.abort(error);
        }
      }, this.options.renewEveryMs ?? 20_000);

      // Budget time counts active execution only: time spent paused or waiting for approval is excluded.
      const priorUsage = job.usage as { budget?: object; activeMs?: number };
      const activeMs = priorUsage.activeMs ?? (job.attempts > 1 && job.startedAt ? Date.now() - Date.parse(job.startedAt) : 0);
      const runStarted = Date.now();
      const budget = new Budget(limits, runStarted - activeMs, priorUsage.budget);
      const control = job.budget as JobControl;
      budget.setExtension(control.extensionMinutes ?? 0);
      this.budgets.set(jobId, budget);
      this.guidance.set(jobId, (control.guidance ?? []).map((item) => item.text));
      const usage = () => ({ budget: budget.usage, activeMs: activeMs + (Date.now() - runStarted) });
      const emitUsage = () => emit({ type: "usage", elapsedMs: Date.now() - Date.parse(job!.createdAt), activeMs: activeMs + (Date.now() - runStarted),
        promptTokens: budget.usage.promptTokens, completionTokens: budget.usage.completionTokens,
        modelCalls: budget.usage.modelCalls, toolCalls: budget.usage.toolCalls });
      const flushTimer = setInterval(() => { emitUsage(); void flush(); }, this.options.flushEveryMs ?? 400);
      const signal = AbortSignal.any([controller.signal, budget.signal]);
      emit({ type: "status", status: "running", message: job.attempts > 1 ? `Resumed (attempt ${job.attempts})` : undefined });
      try {
        const startJob: StartJob = async (spec) => {
          const child = await store.createJob({ kind: spec.kind, mode: job!.mode, title: spec.title,
            input: { ...spec.input, conversationId: job!.conversationId }, conversationId: job!.conversationId });
          this.start(userId, child.id);
          return { id: child.id };
        };
        const outcome = await executor({ ...environment, job, signal, budget, emit, startJob,
          checkpointer: new StoreCheckpointSaver(store), guidance: () => this.guidance.get(jobId) ?? [] });
        if (outcome.status === "incomplete") {
          emit({ type: "status", status: "incomplete", message: outcome.reason });
          await store.updateJob(jobId, { status: "incomplete", result: outcome.result, error: outcome.reason.slice(0, 4000), usage: usage(),
            leaseOwner: null, leaseExpiresAt: null });
        } else if (outcome.status === "interrupted") {
          const latest = (await store.listApprovals(jobId)).at(-1);
          const approval = latest?.status === "pending" && latest.tool === outcome.request.tool
            && stableHash(latest.arguments) === outcome.request.argumentsHash ? latest
            : await store.createApproval({ jobId, tool: outcome.request.tool, risk: outcome.request.risk,
              arguments: outcome.request.arguments, preview: outcome.request.preview });
          emit({ type: "approval", approvalId: approval.id, tool: outcome.request.tool, risk: outcome.request.risk,
            arguments: outcome.request.arguments, preview: outcome.request.preview });
          emit({ type: "status", status: "waiting_approval" });
          await store.updateJob(jobId, { status: "waiting_approval", usage: usage(), leaseOwner: null, leaseExpiresAt: null });
        } else {
          emit({ type: "status", status: "succeeded" });
          await store.updateJob(jobId, { status: "succeeded", result: outcome.result, usage: usage(),
            finishedAt: new Date().toISOString(), leaseOwner: null, leaseExpiresAt: null });
        }
      } catch (error) {
        const reason = controller.signal.aborted ? controller.signal.reason : error;
        const message = error instanceof Error ? error.message : String(error);
        if (reason instanceof Error && reason.message === "cancelled") {
          emit({ type: "status", status: "cancelled" });
          await store.updateJob(jobId, { status: "cancelled", usage: usage(), finishedAt: new Date().toISOString(), leaseOwner: null, leaseExpiresAt: null });
        } else if (reason instanceof Error && reason.message === "paused") {
          emit({ type: "status", status: "paused", message: "Paused. Completed stages are kept; resume continues from the last checkpoint." });
          const current = await store.getJob(jobId).catch(() => null);
          await store.updateJob(jobId, { status: "paused", usage: usage(), leaseOwner: null, leaseExpiresAt: null,
            budget: { ...((current?.budget ?? {}) as JobControl), pauseRequested: false } }).catch(() => {});
        } else if (budget.expired || error instanceof BudgetExceeded) {
          // Never overrun silently and never discard work: completed stages stay in the checkpoint and saved drafts stay saved.
          const why = error instanceof BudgetExceeded ? message : budget.signal.reason instanceof Error ? budget.signal.reason.message : "The job reached its time budget.";
          emit({ type: "status", status: "incomplete", message: why + " Completed work is preserved; extend the budget and resume to continue." });
          await store.updateJob(jobId, { status: "incomplete", error: why.slice(0, 4000), usage: usage(), leaseOwner: null, leaseExpiresAt: null }).catch(() => {});
        } else if (this.options.isCredentialError?.(reason) || this.options.isCredentialError?.(error) || (reason instanceof Error && reason.message === "lease lost")) {
          // Leave the job resumable. If the store is unreachable the expired lease achieves the same.
          emit({ type: "status", status: "waiting_for_worker", message: "Paused: waiting for the owner's session to continue." });
          await store.updateJob(jobId, { status: "waiting_for_worker", usage: usage(), leaseOwner: null, leaseExpiresAt: null }).catch(() => {});
        } else {
          emit({ type: "error", message, retryable: !(error instanceof BudgetExceeded) });
          emit({ type: "status", status: "failed", message });
          await store.updateJob(jobId, { status: "failed", error: message.slice(0, 4000), usage: usage(),
            finishedAt: new Date().toISOString(), leaseOwner: null, leaseExpiresAt: null }).catch(() => {});
        }
      } finally {
        budget.dispose();
        this.budgets.delete(jobId);
        this.guidance.delete(jobId);
        clearInterval(flushTimer);
        clearInterval(renewTimer);
        await flush();
      }
    } catch (error) {
      console.warn("AI job could not run:", error instanceof Error ? error.message : error);
    }
  }
}
