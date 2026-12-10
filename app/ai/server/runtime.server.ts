// Process-wide AI runtime: the durable job runner, the model gateway factory and server-side
// provider credentials. Credentials are read from the environment by name; the database only
// stores the variable's name, never its value.
import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizeBudget } from "../budget";
import { ModelGateway } from "../gateway";
import { createAssistantExecutor } from "../jobs/assistant-executor.server";
import { CredentialsUnavailable, delegatedClient } from "../jobs/credentials.server";
import { createProductionExecutor } from "../jobs/production-executor.server";
import { JobRunner, type JobExecution } from "../jobs/runner";
import { ModelHealth } from "../models/router";
import type { AiStore, ProviderRow } from "../persistence/store";
import { SupabaseAiStore } from "../persistence/supabase-store.server";
import type { ProviderConnection } from "../providers/openai-compatible";
import { createFrameRenderer, renderingAvailable } from "../render/frames.server";
import { SUPER_ADMIN_CAPABILITIES, wisnipTools } from "../tools/index.server";

const ENV_NAME = /^[A-Z][A-Z0-9_]{1,60}_API_KEY$/;

/** Resolves a provider's connection from the environment. Only *_API_KEY variables can be referenced. */
export function providerConnection(provider: Pick<ProviderRow, "baseUrl" | "apiKeyEnv" | "enabled">, env: NodeJS.ProcessEnv = process.env): ProviderConnection | null {
  if (!provider.enabled || !ENV_NAME.test(provider.apiKeyEnv)) return null;
  const apiKey = env[provider.apiKeyEnv];
  if (!apiKey) return null;
  const override = env[provider.apiKeyEnv.replace(/_API_KEY$/, "_BASE_URL")];
  const baseUrl = (override || provider.baseUrl).replace(/\/+$/, "");
  if (!/^https:\/\//.test(baseUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(baseUrl + "/")) return null;
  return { baseUrl, apiKey };
}

const health = new ModelHealth();

/**
 * Builds a gateway bound to a store. Providers and models are loaded once, on the first request
 * (routing always loads models before asking for a connection); usage is recorded per call.
 */
export function createGateway(store: AiStore, extras: Partial<ConstructorParameters<typeof ModelGateway>[0]> = {}) {
  const connections = new Map<string, ProviderConnection | null>();
  let models: Promise<Awaited<ReturnType<AiStore["listModels"]>>> | null = null;
  return new ModelGateway({
    models: () => models ??= (async () => {
      for (const provider of await store.listProviders()) connections.set(provider.id, providerConnection(provider));
      return (await store.listModels()).filter((model) => connections.get(model.providerId));
    })(),
    connection: (id) => connections.get(id) ?? null,
    health,
    recordUsage: (record) => store.recordUsage(record).catch(() => {}),
    ...extras,
  });
}

const jobGateway = (x: JobExecution) => createGateway(x.store, { budget: x.budget, emit: x.emit,
  recordUsage: (record) => x.store.recordUsage({ ...record, jobId: x.job.id }).catch(() => {}) });

type Runtime = { runner: JobRunner };
const state = globalThis as typeof globalThis & { __wisnipAiRuntime?: Runtime };

export function aiRuntime(): Runtime {
  if (state.__wisnipAiRuntime) return state.__wisnipAiRuntime;
  const capabilities = () => SUPER_ADMIN_CAPABILITIES;
  const runner = new JobRunner({
    environment: (userId) => {
      const db = delegatedClient(userId);
      return { store: new SupabaseAiStore(db, userId), db, render: renderingAvailable() ? createFrameRenderer(db) : undefined };
    },
    executors: {
      assistant: createAssistantExecutor({ gateway: jobGateway, tools: wisnipTools(), capabilities }),
      production: createProductionExecutor({ gateway: jobGateway, capabilities }),
    },
    limits: async (store) => normalizeBudget((await store.getConfig<Record<string, unknown>>("ai.budgets").catch(() => null)) ?? {}),
    isCredentialError: (error) => error instanceof CredentialsUnavailable || (error instanceof Error && /JWT expired|invalid JWT/i.test(error.message)),
  });
  return state.__wisnipAiRuntime = { runner };
}

export function requestStore(db: SupabaseClient, userId: string) {
  return new SupabaseAiStore(db, userId);
}
