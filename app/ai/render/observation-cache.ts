// Observation cache: rendered frames and execution results keyed by the draft's content digest and the
// exact request (frames, viewport, format, subtitles, actions, script...). Any change to the production
// changes the digest, so stale observations are never served; identical requests on an unchanged draft
// are answered without launching a browser. Bounded by entries and bytes; least recently used first out.
export class ObservationCache<T> {
  private entries = new Map<string, { value: T; bytes: number }>();
  private bytes = 0;
  hits = 0;
  misses = 0;
  constructor(private maxEntries = 16, private maxBytes = 64 * 1024 * 1024) {}

  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) { this.misses++; return undefined; }
    this.entries.delete(key); this.entries.set(key, entry); // most recent last
    this.hits++;
    return entry.value;
  }

  set(key: string, value: T, bytes: number): void {
    if (bytes > this.maxBytes) return;
    const old = this.entries.get(key);
    if (old) { this.bytes -= old.bytes; this.entries.delete(key); }
    this.entries.set(key, { value, bytes });
    this.bytes += bytes;
    while (this.entries.size > this.maxEntries || this.bytes > this.maxBytes) {
      const [oldest, entry] = this.entries.entries().next().value!;
      this.entries.delete(oldest); this.bytes -= entry.bytes;
    }
  }

  get size() { return this.entries.size; }
}

/** Stable key: digest plus the request with keys sorted (order of object keys does not matter). */
export function observationKey(digest: string, request: unknown): string {
  const canonical = (value: unknown): string => Array.isArray(value) ? "[" + value.map(canonical).join(",") + "]"
    : value && typeof value === "object" ? "{" + Object.keys(value).sort().filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => JSON.stringify(k) + ":" + canonical((value as Record<string, unknown>)[k])).join(",") + "}"
    : JSON.stringify(value) ?? "null";
  return digest + "|" + canonical(request);
}
