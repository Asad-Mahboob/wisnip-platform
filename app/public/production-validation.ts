import { rememberPrecompiledCheck } from "../runtime/visual/precompiled";
import type { CodeModule } from "../production/types";
import type { Production } from "../production";
import { validateProduction } from "../production/validation";
import type { Resource } from "../resources/types";
import { validateResource } from "../resources/validation";
import { isRawJson, type RawJson } from "./playback-request";

type Issue = { path: string; message: string };
type Kind = "production" | "resource";
export type ValidationRequest = { id: number; kind: Kind; value?: unknown; json?: string };
export type ValidationResponse = { id: number; value: Production | Resource; checked?: CodeModule[] } | { id: number; issues: Issue[] };

type Pending = { kind: Kind; input: unknown; resolve(value: unknown): void; reject(error: Error): void };

let worker: Worker | undefined;
let unavailable = false;
let sequence = 0;
const pending = new Map<number, Pending>();

function invalid(kind: Kind, issues: Issue[]) {
  return new Error(`Invalid ${kind}:\n` +
    issues.map(issue => `${issue.path || kind}: ${issue.message}`).join("\n"));
}

/** The identical schema on this thread: the fallback when no worker can be used. */
function validateHere(kind: Kind, input: unknown) {
  if (isRawJson(input)) input = JSON.parse(input.json);
  if (kind === "production") {
    const result = validateProduction(input);
    if (!result.success) throw invalid(kind, result.issues);
    return result.production;
  }
  const result = validateResource(input);
  if (!result.success) throw invalid(kind, result.issues);
  return result.resource;
}

function settleHere(request: Pending) {
  try { request.resolve(validateHere(request.kind, request.input)); }
  catch (error) { request.reject(error as Error); }
}

/** Stops using the worker and validates anything still waiting on this thread. */
function retire() {
  unavailable = true;
  worker?.terminate();
  worker = undefined;
  const waiting = [...pending.values()];
  pending.clear();
  waiting.forEach(settleHere);
}

function connect() {
  if (worker || unavailable) return worker;
  if (typeof Worker === "undefined") {
    unavailable = true;
    return;
  }
  try {
    const created = worker = new Worker(new URL("./production-validation.worker.ts", import.meta.url), {
      type: "module",
      name: "wisnip-production-validation",
    });
    created.onmessage = (event: MessageEvent<ValidationResponse>) => {
      const request = pending.get(event.data.id);
      if (!request) return;
      pending.delete(event.data.id);
      if ("value" in event.data) {
        // The single structured clone preserves identity with the scene tree.
        for (const module of event.data.checked ?? []) rememberPrecompiledCheck(module, true);
        request.resolve(event.data.value);
      } else request.reject(invalid(request.kind, event.data.issues));
    };
    created.onerror = event => {
      event.preventDefault();
      if (worker === created) retire();
    };
    created.onmessageerror = () => {
      if (worker === created) retire();
    };
  } catch {
    retire();
  }
  return worker;
}

/** Starts the validation worker ahead of the first production so its module loads in parallel. */
export function prepareProductionValidation() {
  connect();
}

function validateOffThread<T>(kind: Kind, input: unknown): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const request: Pending = { kind, input, resolve: resolve as (value: unknown) => void, reject };
    const target = connect();
    if (!target) return settleHere(request);
    const id = ++sequence;
    pending.set(id, request);
    try {
      target.postMessage((isRawJson(input) ? { id, kind, json: input.json } : { id, kind, value: input }) satisfies ValidationRequest);
    } catch {
      // A value that cannot be cloned is not JSON; let the schema report it here.
      pending.delete(id);
      settleHere(request);
    }
  });
}

/**
 * Applies the full production schema off the main thread. The result is the
 * structured clone of the schema's output, equivalent to validateProduction's.
 * Falls back to this thread when workers are unavailable or fail.
 */
export function validateProductionOffThread(input: unknown | RawJson) {
  return validateOffThread<Production>("production", input);
}

/** The resource schema off the main thread, with the same fallback. */
export function validateResourceOffThread(input: unknown) {
  return validateOffThread<Resource>("resource", input);
}
