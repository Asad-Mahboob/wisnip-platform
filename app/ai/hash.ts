/** Canonical JSON (sorted keys) used to bind approvals to the exact arguments that were reviewed. */
export function stableHash(value: unknown): string {
  const sort = (input: unknown): unknown => Array.isArray(input) ? input.map(sort)
    : input && typeof input === "object" ? Object.fromEntries(Object.keys(input).sort().map((key) => [key, sort((input as Record<string, unknown>)[key])]))
    : input;
  return JSON.stringify(sort(value));
}
