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
import { FINISHED_STATUSES } from "../types";

export type JobEnvironment = { store: AiStore; db: SupabaseClient; render?: FrameRenderer };

export type StartJob = (input: { kind: "production"; title: string; input: Record<string, unknown> }) => Promise<{ id: string }>;

export type JobExecution = JobEnvironment & {
  job: JobRow;
  signal: AbortSignal;
  budget: Budget;
  checkpointer: StoreCheckpointSaver;
  emit: (event: AiEvent) => void;
  startJob: StartJob;
};

export type ExecutionOutcome =
  | { status: "succeeded"; result: Record<string, unknown> }
  | { status: "interrupted"; request: ApprovalRequest };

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
      const flushTimer = setInterval(flush, this.options.flushEveryMs ?? 400);
      const renewTimer = setInterval(async () => {
        try {
          const current = await store.getJob(jobId);
          if (current?.cancelRequested) controller.abort(new Error("cancelled"));
          else if (!(await store.renewLease(jobId, this.workerId, leaseSeconds))) controller.abort(new Error("lease lost"));
        } catch (error) {
          if (this.options.isCredentialError?.(error)) controller.abort(error);
        }
      }, this.options.renewEveryMs ?? 20_000);

      const budget = new Budget(limits, Date.parse(job.startedAt ?? job.createdAt), (job.usage as { budget?: object }).budget);
      emit({ type: "status", status: "running", message: job.attempts > 1 ? `Resumed (attempt ${job.attempts})` : undefined });
      try {
        const startJob: StartJob = async (spec) => {
          const child = await store.createJob({ kind: spec.kind, mode: job!.mode, title: spec.title,
            input: { ...spec.input, conversationId: job!.conversationId }, conversationId: job!.conversationId });
          this.start(userId, child.id);
          return { id: child.id };
        };
        const outcome = await executor({ ...environment, job, signal: controller.signal, budget, emit, startJob,
          checkpointer: new StoreCheckpointSaver(store) });
        if (outcome.status === "interrupted") {
          const latest = (await store.listApprovals(jobId)).at(-1);
          const approval = latest?.status === "pending" && latest.tool === outcome.request.tool
            && stableHash(latest.arguments) === outcome.request.argumentsHash ? latest
            : await store.createApproval({ jobId, tool: outcome.request.tool, risk: outcome.request.risk,
              arguments: outcome.request.arguments, preview: outcome.request.preview });
          emit({ type: "approval", approvalId: approval.id, tool: outcome.request.tool, risk: outcome.request.risk,
            arguments: outcome.request.arguments, preview: outcome.request.preview });
          emit({ type: "status", status: "waiting_approval" });
          await store.updateJob(jobId, { status: "waiting_approval", usage: { budget: budget.usage }, leaseOwner: null, leaseExpiresAt: null });
        } else {
          emit({ type: "status", status: "succeeded" });
          await store.updateJob(jobId, { status: "succeeded", result: outcome.result, usage: { budget: budget.usage },
            finishedAt: new Date().toISOString(), leaseOwner: null, leaseExpiresAt: null });
        }
      } catch (error) {
        const reason = controller.signal.aborted ? controller.signal.reason : error;
        const message = error instanceof Error ? error.message : String(error);
        if (reason instanceof Error && reason.message === "cancelled") {
          emit({ type: "status", status: "cancelled" });
          await store.updateJob(jobId, { status: "cancelled", usage: { budget: budget.usage }, finishedAt: new Date().toISOString(), leaseOwner: null, leaseExpiresAt: null });
        } else if (this.options.isCredentialError?.(reason) || this.options.isCredentialError?.(error) || (reason instanceof Error && reason.message === "lease lost")) {
          // Leave the job resumable. If the store is unreachable the expired lease achieves the same.
          emit({ type: "status", status: "waiting_for_worker", message: "Paused: waiting for the owner's session to continue." });
          await store.updateJob(jobId, { status: "waiting_for_worker", usage: { budget: budget.usage }, leaseOwner: null, leaseExpiresAt: null }).catch(() => {});
        } else {
          emit({ type: "error", message, retryable: !(error instanceof BudgetExceeded) });
          emit({ type: "status", status: "failed", message });
          await store.updateJob(jobId, { status: "failed", error: message.slice(0, 4000), usage: { budget: budget.usage },
            finishedAt: new Date().toISOString(), leaseOwner: null, leaseExpiresAt: null }).catch(() => {});
        }
      } finally {
        clearInterval(flushTimer);
        clearInterval(renewTimer);
        await flush();
      }
    } catch (error) {
      console.warn("AI job could not run:", error instanceof Error ? error.message : error);
    }
  }
}
