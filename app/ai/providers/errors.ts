export type ProviderErrorKind =
  | "rate_limited"   // 429: retry the same model after a delay
  | "overloaded"     // 502/503/504 or queue limits: retry, then fall back
  | "timeout"        // request deadline exceeded
  | "unavailable"    // 404/model not provisioned for this account: fall back immediately
  | "unsupported"    // 400 caused by an unsupported feature (tools, schema, images)
  | "invalid"        // other 4xx: do not retry
  | "auth"           // 401/403: configuration problem
  | "cancelled"
  | "network";

export class ProviderError extends Error {
  constructor(
    readonly kind: ProviderErrorKind,
    message: string,
    readonly status = 0,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = "ProviderError";
  }
  get retryable() {
    return this.kind === "rate_limited" || this.kind === "overloaded" || this.kind === "timeout" || this.kind === "network";
  }
  /** Whether another model may succeed where this one failed. */
  get fallback() {
    return this.retryable || this.kind === "unavailable" || this.kind === "unsupported";
  }
}

export function classifyHttpError(status: number, body: string, retryAfter: string | null): ProviderError {
  const text = body.slice(0, 300).replace(/\s+/g, " ");
  const delay = parseRetryAfter(retryAfter);
  if (status === 429) return new ProviderError("rate_limited", "Rate limited: " + text, status, delay);
  if (status === 401 || status === 403) return new ProviderError("auth", "Provider rejected the credential (" + status + ").", status);
  if (status === 404) return new ProviderError("unavailable", "Model unavailable: " + text, status);
  if (status === 408) return new ProviderError("timeout", "Provider timeout: " + text, status, delay);
  if (status >= 500 || /overload|queue|capacity/i.test(text)) return new ProviderError("overloaded", "Provider overloaded: " + text, status, delay);
  if (status === 400 && /multimodal|image|tool|function|response_format|json_schema|not supported|unsupported/i.test(text))
    return new ProviderError("unsupported", "Unsupported request: " + text, status);
  return new ProviderError("invalid", "Provider rejected the request (" + status + "): " + text, status);
}

export function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, Math.min(120_000, seconds * 1000));
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, Math.min(120_000, date - Date.now())) : null;
}

export function toProviderError(error: unknown, signal?: AbortSignal): ProviderError {
  if (error instanceof ProviderError) return error;
  if (signal?.aborted) return new ProviderError("cancelled", "Cancelled.");
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"))
    return new ProviderError("timeout", "The model request timed out.");
  return new ProviderError("network", error instanceof Error ? error.message : String(error));
}
