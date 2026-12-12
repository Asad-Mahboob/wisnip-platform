// Comparing a heard transcript with the narration script: word accuracy (1 − word error rate) and the
// words that were missed or added. Pure.
const words = (text: string) => text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
  .replace(/[^a-z0-9\s']/g, " ").replace(/'/g, "").split(/\s+/).filter(Boolean);

export function compareTranscript(script: string, heard: string) {
  const a = words(script), b = words(heard);
  // Levenshtein over words, keeping the alignment to report missed/added words.
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  const missed: string[] = [], added: string[] = [];
  for (let i = a.length, j = b.length; i > 0 || j > 0;) {
    if (i > 0 && j > 0 && a[i - 1] === b[j - 1] && d[i][j] === d[i - 1][j - 1]) { i--; j--; }
    else if (i > 0 && j > 0 && d[i][j] === d[i - 1][j - 1] + 1) { missed.unshift(a[i - 1]); added.unshift(b[j - 1]); i--; j--; }
    else if (i > 0 && d[i][j] === d[i - 1][j] + 1) { missed.unshift(a[i - 1]); i--; }
    else { added.unshift(b[j - 1]); j--; }
  }
  return { accuracy: a.length ? Math.max(0, 1 - d[a.length][b.length] / a.length) : 1, scriptWords: a.length, missed: missed.slice(0, 20), added: added.slice(0, 20) };
}
