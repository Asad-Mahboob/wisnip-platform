import { playbackDiagnostic } from "./playback-diagnostics";

type Pending = { controller: AbortController; promise: Promise<unknown>; consumers: number };
const pending = new Map<string, Pending>();

export async function read<T>(url: string, signal?: AbortSignal, priority: RequestPriority = "auto",
  timeoutMs = 15_000, parent?: AbortSignal): Promise<T> {
  const signals = [signal, parent].filter((value): value is AbortSignal => !!value);
  for (const input of signals) {
    if (input.aborted) throw input.reason ?? new DOMException("Request cancelled.", "AbortError");
  }
  let request = pending.get(url);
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
      return response.json();
    }).finally(() => {
      playbackDiagnostic("network", { kind, status, ms: Math.round(performance.now() - start), cancelled: controller.signal.aborted, serverTiming });
      if (pending.get(url)?.controller === controller) pending.delete(url);
    });
    request = { controller, promise, consumers: 0 };
    pending.set(url, request);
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
    if (--shared.consumers === 0 && pending.get(url) === shared) {
      pending.delete(url);
      shared.controller.abort();
    }
  }
}

