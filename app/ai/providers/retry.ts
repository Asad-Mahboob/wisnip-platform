import { ProviderError, toProviderError } from "./errors";

export type RetryPolicy = { attempts: number; baseDelayMs: number; maxDelayMs: number };
export const defaultRetryPolicy: RetryPolicy = { attempts: 3, baseDelayMs: 800, maxDelayMs: 20_000 };

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ProviderError("cancelled", "Cancelled."));
    const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, ms);
    const abort = () => { clearTimeout(timer); reject(new ProviderError("cancelled", "Cancelled.")); };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

export function backoff(policy: RetryPolicy, attempt: number, hint: number | null, random = Math.random): number {
  if (hint !== null) return Math.min(policy.maxDelayMs, hint);
  const exponential = policy.baseDelayMs * 2 ** (attempt - 1);
  return Math.round(Math.min(policy.maxDelayMs, exponential) * (0.5 + random() / 2));
}

/** Retries retryable provider errors with jittered exponential backoff, honoring Retry-After. */
export async function withRetry<T>(
  run: (attempt: number) => Promise<T>,
  options: { policy?: RetryPolicy; signal?: AbortSignal; onRetry?: (error: ProviderError, attempt: number, delayMs: number) => void;
    /** Return false to stop retrying an otherwise retryable error (e.g. a failed media-screening path). */
    retryIf?: (error: ProviderError) => boolean } = {},
): Promise<T> {
  const policy = options.policy ?? defaultRetryPolicy;
  for (let attempt = 1; ; attempt++) {
    try {
      return await run(attempt);
    } catch (raw) {
      const error = toProviderError(raw, options.signal);
      // Our own deadline (status 0) means the model is too slow for this request: fall back instead of waiting again.
      const localTimeout = error.kind === "timeout" && error.status === 0;
      if (!error.retryable || localTimeout || attempt >= policy.attempts || options.signal?.aborted || options.retryIf?.(error) === false) throw error;
      const delay = backoff(policy, attempt, error.retryAfterMs);
      options.onRetry?.(error, attempt, delay);
      await sleep(delay, options.signal);
    }
  }
}
