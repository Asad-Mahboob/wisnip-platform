import { readFileSync, readdirSync } from "node:fs";

// Usage: node scripts/bench/flow-feed-results.mjs <phase> [<phase> ...]
for (const phase of process.argv.slice(2)) {
  const dir = "node_modules/.cache/flow-" + phase;
  const files = readdirSync(dir);
  const read = name => JSON.parse(readFileSync(dir + "/" + name, "utf8"));
  for (const [device, width] of [["mobile", 393], ["desktop", 1366]]) {
    const reports = files.filter(f => f.startsWith(device) && f.endsWith(".lh.json")).map(read);
    summarize(phase + " " + device, reports.map(report => {
      if (report.runtimeError) throw new Error(report.runtimeError.message);
      const audits = report.audits;
      const value = key => audits[key].numericValue;
      const main = audits["mainthread-work-breakdown"].details.items;
      const requests = audits["network-requests"].details.items;
      return {
        score: report.categories.performance.score * 100,
        tbt: value("total-blocking-time"),
        si: value("speed-index"),
        fcp: value("first-contentful-paint"),
        lcp: value("largest-contentful-paint"),
        cls: value("cumulative-layout-shift"),
        main: value("mainthread-work-breakdown"),
        tasks: audits["long-tasks"].details.items.length,
        jsBytes: requests.filter(r => r.resourceType === "Script" || r.url.includes("/visual-runtime-"))
          .reduce((sum, r) => sum + r.transferSize, 0),
        evaluation: main.find(r => r.group === "scriptEvaluation")?.duration,
        compilation: main.find(r => r.group === "scriptParseCompile")?.duration,
      };
    }));
    for (const temp of ["cold", "warm"]) {
      const runs = files.filter(f => f.startsWith(width + "-feed-") && f.endsWith("-" + temp + ".json")).map(read);
      summarize(phase + " " + device + " " + temp, runs.map(run => {
        const flow = run.diagnostics?.filter(e => e.mode === "flow") ?? [];
        const sample = flow.find(e => e.event === "playback-sample");
        const acks = run.acks;
        const gaps = acks.slice(1).map((v, i) => v - acks[i]).sort((a, b) => a - b);
        return {
          ttfb: run.ttfb,
          resources: flow.find(e => e.event === "resources-ready")?.time,
          first: acks[0],
          secondAck: acks[1],
          advancing: run.firstAdvance,
          audio: flow.find(e => e.event === "audio-output-signal")?.time,
          fps: sample?.fps,
          drift: Math.abs(sample?.driftMs),
          p95: gaps[Math.floor(gaps.length * .95)],
          heapMiB: run.metrics.JSHeapUsedSize / 2 ** 20,
          ...(temp === "warm" ? { switch: run.switchMs } : {}),
        };
      }));
    }
  }
}

function summarize(label, rows) {
  if (!rows.length) return;
  const result = Object.keys(rows[0]).map(key => {
    const values = rows.map(r => r[key]).filter(Number.isFinite).sort((a, b) => a - b);
    if (values.length !== 5) return key + " incomplete (" + values.length + "/5)";
    const worst = ["fps", "score"].includes(key) ? values[0] : values.at(-1);
    return key + " " + +values[2].toFixed(2) + "/" + +worst.toFixed(2);
  });
  console.log(label, result.join(" "));
}
