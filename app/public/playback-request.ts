import { playbackDiagnostic } from "./playback-diagnostics";

/**
 * An unparsed JSON response body. Validation parses it where it validates it (the validation
 * worker), so a large definition is neither parsed on the main thread nor structured-cloned into
 * the worker (a string is copied as one block).
 */
export type RawJson = { readonly json: string };
export const rawJson = (json: string): RawJson => ({ json });
export const isRawJson = (value: unknown): value is RawJson =>
  !!value && typeof value === "object" && typeof (value as RawJson).json === "string" && Object.keys(value).length === 1;

type Pending = { controller: AbortController; promise: Promise<unknown>; consumers: number };
const pending = new Map<string, Pending>();

export function read<T>(url: string, signal?: AbortSignal, priority: RequestPriority = "auto",
  timeoutMs = 15_000, parent?: AbortSignal): Promise<T> {
  return request<T>(url, "json", signal, priority, timeoutMs, parent);
}

/**
 * The response body as text, unparsed: for a JSON definition that is parsed where it is
 * validated (the validation worker), instead of on the main thread and then copied there.
 */
export function readText(url: string, signal?: AbortSignal, priority: RequestPriority = "auto",
  timeoutMs = 15_000, parent?: AbortSignal): Promise<string> {
  return request<string>(url, "text", signal, priority, timeoutMs, parent);
}

async function request<T>(url: string, format: "json" | "text", signal?: AbortSignal, priority: RequestPriority = "auto",
  timeoutMs = 15_000, parent?: AbortSignal): Promise<T> {
  const signals = [signal, parent].filter((value): value is AbortSignal => !!value);
  for (const input of signals) {
    if (input.aborted) throw input.reason ?? new DOMException("Request cancelled.", "AbortError");
  }
  const key = format === "json" ? url : "text\u0000" + url;
  let request = pending.get(key);
  if (!request) {
    const controller = new AbortController();
    const start = performance.now();
    const query = new URL(url, "http://localhost").searchParams;
    const kind = query.has("resolve") ? "resource-batch" : query.has("asset") ? "asset-url" :
      query.has("resource") ? "resource" : query.has("scene") ? "scene" : "production";
    let status: number | undefined;
    let serverTiming: string | undefined;
    const promise = fetch(url, { signal: controller.signal, priority }).then(response => {
      status = response.status;
      serverTiming = response.headers.get("Server-Timing") ?? undefined;
      if (!response.ok) throw new Error("Playback " + kind + " request failed (HTTP " + status + ").");
      return format === "json" ? response.json() : response.text();
    }).finally(() => {
      playbackDiagnostic("network", { kind, status, ms: Math.round(performance.now() - start), cancelled: controller.signal.aborted, serverTiming });
      if (pending.get(key)?.controller === controller) pending.delete(key);
    });
    request = { controller, promise, consumers: 0 };
    pending.set(key, request);
  }
  const shared = request;
  shared.consumers++;
  const cleanups: (() => void)[] = [];
  try {
    return await Promise.race([
      shared.promise,
      new Promise<never>((_, reject) => {
        const timer = setTimeout(() => reject(new Error("Playback request timed out.")), timeoutMs);
        cleanups.push(() => clearTimeout(timer));
        for (const input of signals) {
          const cancel = () => reject(input.reason ?? new DOMException("Request cancelled.", "AbortError"));
          input.addEventListener("abort", cancel, { once: true });
          cleanups.push(() => input.removeEventListener("abort", cancel));
        }
      }),
    ]) as T;
  } finally {
    for (const cleanup of cleanups) cleanup();
    if (--shared.consumers === 0 && pending.get(key) === shared) {
      pending.delete(key);
      shared.controller.abort();
    }
  }
}

