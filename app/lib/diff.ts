// Line diff (longest common subsequence) for reviewing text changes such as skill versions.
// Bounded: inputs beyond `maxLines` are compared as a whole replacement.
export type DiffLine = { kind: "same" | "add" | "remove"; text: string };

export function lineDiff(before: string, after: string, maxLines = 3000): DiffLine[] {
  const a = before.split("\n"), b = after.split("\n");
  if (a.length > maxLines || b.length > maxLines)
    return [...a.map((text) => ({ kind: "remove" as const, text })), ...b.map((text) => ({ kind: "add" as const, text }))];
  const table = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  const out: DiffLine[] = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { out.push({ kind: "same", text: a[i] }); i++; j++; }
    else if (table[i + 1][j] >= table[i][j + 1]) out.push({ kind: "remove", text: a[i++] });
    else out.push({ kind: "add", text: b[j++] });
  }
  while (i < a.length) out.push({ kind: "remove", text: a[i++] });
  while (j < b.length) out.push({ kind: "add", text: b[j++] });
  return out;
}

/** Keeps changed lines with `context` unchanged lines around them; long unchanged runs collapse to a marker. */
export function compactDiff(lines: DiffLine[], context = 3): (DiffLine | { kind: "skip"; count: number })[] {
  const keep = new Set<number>();
  lines.forEach((line, index) => { if (line.kind !== "same") for (let k = index - context; k <= index + context; k++) keep.add(k); });
  const out: (DiffLine | { kind: "skip"; count: number })[] = [];
  let skipped = 0;
  lines.forEach((line, index) => {
    if (keep.has(index)) { if (skipped) { out.push({ kind: "skip", count: skipped }); skipped = 0; } out.push(line); }
    else skipped++;
  });
  if (skipped) out.push({ kind: "skip", count: skipped });
  return out;
}
