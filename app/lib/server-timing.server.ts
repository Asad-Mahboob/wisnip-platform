import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Request timing for the public server.
 *
 * Each request runs inside an AsyncLocalStorage scope opened by the request-handler
 * instrumentation in `entry.server.tsx`. Work started from that request (loaders, Supabase
 * fetches, production preparation, rendering) records durations into the scope without
 * awaiting anything extra, so measurement never adds a synchronisation barrier.
 *
 * Only durations, counts and cache outcomes are recorded. URLs, query strings, user ids,
 * cookies and response bodies are never stored, logged or sent in headers.
 */

/** Time from process start until this module was evaluated: the server build's initialisation. */
export const instanceReadyAt = performance.now();
/** CPU time used by the process until then (module loading and evaluation). */
const initCpu = process.cpuUsage();
const cpuMs = (usage: NodeJS.CpuUsage) => (usage.user + usage.system) / 1000;
let requestsServed = 0;

type Span = { count: number; ms: number };

export type RequestTiming = {
  start: number;
  /** Process CPU usage at arrival. Per-request CPU is exact only when requests do not overlap. */
  cpu: NodeJS.CpuUsage;
  /** First request served by this process (an application cold start). */
  cold: boolean;
  /** Process age when this request arrived, for the first request only. */
  instanceAge?: number;
  spans: Map<string, Span>;
  flags: Map<string, string>;
  /** Supabase calls by kind (rpc name, auth, storage, rest table). Logged, never sent in headers. */
  calls: Map<string, Span>;
  /** Resolves when the response has started: the document shell or the data response is ready. */
  started: Promise<void>;
  markStarted(): void;
};

const storage = new AsyncLocalStorage<RequestTiming>();

export function createRequestTiming(): RequestTiming {
  const cold = requestsServed++ === 0;
  let markStarted!: () => void;
  const started = new Promise<void>(resolve => { markStarted = resolve; });
  return {
    start: performance.now(), cpu: process.cpuUsage(), cold, instanceAge: cold ? performance.now() : undefined,
    spans: new Map(), flags: new Map(), calls: new Map(), started, markStarted,
  };
}

/**
 * Resolves once the current response has started (shell flushed or data response ready).
 *
 * CPU-bound work whose result is streamed later (deferred loader data) waits for this, so it
 * never delays the first byte on Node's single event loop. Network requests should be started
 * before waiting. Outside a request it resolves at once; a safety timer bounds the wait.
 */
export function responseStarted(): Promise<void> {
  const timing = storage.getStore();
  if (!timing) return Promise.resolve();
  return Promise.race([timing.started, new Promise<void>(resolve => setTimeout(resolve, 2_000).unref())]);
}

export function runWithTiming<T>(timing: RequestTiming, fn: () => T): T {
  return storage.run(timing, fn);
}

export function currentTiming(): RequestTiming | undefined {
  return storage.getStore();
}

function add(map: Map<string, Span>, name: string, ms: number) {
  const span = map.get(name);
  if (span) { span.count++; span.ms += ms; } else map.set(name, { count: 1, ms });
}

/** Adds a completed duration to the current request (summed when repeated). */
export function recordSpan(name: string, ms: number, timing = storage.getStore()) {
  if (timing) add(timing.spans, name, ms);
}

/** Records a short, non-sensitive label such as a cache outcome. */
export function recordFlag(name: string, value: string, timing = storage.getStore()) {
  timing?.flags.set(name, value);
}

/** Times a promise or function without changing when or how it is awaited by the caller. */
export function timed<T>(name: string, work: Promise<T> | (() => Promise<T>)): Promise<T> {
  const timing = storage.getStore();
  const started = performance.now();
  const promise = typeof work === "function" ? work() : work;
  if (!timing) return promise;
  const finish = () => add(timing.spans, name, performance.now() - started);
  promise.then(finish, finish);
  return promise;
}

export function timedSync<T>(name: string, work: () => T): T {
  const started = performance.now();
  try { return work(); } finally { recordSpan(name, performance.now() - started); }
}

function callKind(input: RequestInfo | URL): string {
  try {
    const { pathname } = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const [, service, , kind, name] = pathname.split("/");
    if (service === "auth") return "auth";
    if (service === "storage") return "storage";
    if (service === "rest") return kind === "rpc" ? "rpc:" + name : "table:" + kind;
    return service || "other";
  } catch { return "other"; }
}

/**
 * Supabase fetch that records each call's time to response headers (database execution plus
 * network) against the current request. Body download is part of the caller's own work.
 */
export const timedFetch: typeof fetch = (input, init) => {
  const timing = storage.getStore();
  if (!timing) return fetch(input, init);
  const started = performance.now();
  const kind = callKind(input);
  const response = fetch(input, init);
  const finish = () => {
    const ms = performance.now() - started;
    add(timing.calls, kind, ms);
    add(timing.spans, kind === "auth" ? "auth" : "db", ms);
  };
  response.then(finish, finish);
  return response;
};

const round = (ms: number) => Math.round(ms * 10) / 10;

/** Server-Timing value: aggregate durations only. */
export function serverTimingHeader(timing: RequestTiming, extra: Record<string, number> = {}): string {
  const parts: string[] = [];
  if (timing.cold) parts.push(`cold;desc="first request of instance"`, `uptime;dur=${round(timing.instanceAge!)}`,
    `init;dur=${round(instanceReadyAt)}`);
  for (const [name, span] of timing.spans)
    parts.push(`${name};dur=${round(span.ms)}` + (span.count > 1 ? `;desc="${span.count}x"` : ""));
  for (const [name, value] of timing.flags) parts.push(`${name};desc="${value.replace(/[^\w.:/-]/g, "")}"`);
  for (const [name, ms] of Object.entries(extra)) parts.push(`${name};dur=${round(ms)}`);
  return parts.join(", ");
}

export function appendServerTiming(headers: Headers, extra: Record<string, number> = {}) {
  const timing = storage.getStore();
  if (!timing) return;
  headers.append("Server-Timing", serverTimingHeader(timing, { ...extra, app: performance.now() - timing.start }));
}

const logging = process.env.WISNIP_TIMING_LOG !== "0";

/** One structured log line per request. The path is reduced to its route pattern. */
export function logTiming(timing: RequestTiming, fields: Record<string, unknown>) {
  if (!logging) return;
  const spans = Object.fromEntries([...timing.spans].map(([name, span]) => [name, round(span.ms)]));
  const calls = Object.fromEntries([...timing.calls].map(([name, span]) => [name, { n: span.count, ms: round(span.ms) }]));
  console.log(JSON.stringify({
    event: "wisnip.request", ...fields, cold: timing.cold || undefined,
    instanceAgeMs: timing.instanceAge && round(timing.instanceAge), initMs: timing.cold ? round(instanceReadyAt) : undefined,
    initCpuMs: timing.cold ? round(cpuMs(initCpu)) : undefined, cpuMs: round(cpuMs(process.cpuUsage(timing.cpu))),
    spans, calls, flags: Object.fromEntries(timing.flags),
    rssMb: Math.round(process.memoryUsage.rss() / 1048576),
  }));
}
