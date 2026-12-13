import { readFileSync, readdirSync } from "node:fs";
const runs = [];
for (const phase of ["before", "after"]) {
  const dir = "node_modules/.cache/flow-" + phase;
  const files = readdirSync(dir);
  for (const name of files.filter((n) => /-(cold|warm)\.json$/.test(n))) {
    const d = JSON.parse(readFileSync(dir + "/" + name));
    const events = d.diagnostics ?? [],
      at = (event) =>
        events.find((e) => e.event === event && e.mode === "flow")?.time;
    const sample = events
      .filter((e) => e.event === "playback-sample" && e.mode === "flow")
      .at(-1);
    const delta = d.acks
      .slice(1)
      .map((t, i) => t - d.acks[i])
      .sort((a, b) => a - b);
    const trace = name.replace(".json", ".trace.json");
    let scripts, traceSummary;
    if (files.includes(trace)) {
      const t = JSON.parse(readFileSync(dir + "/" + trace));
      const durations = (name) =>
        t.filter((e) => e.name === name && e.dur).map((e) => e.dur / 1000);
      const total = (name) => durations(name).reduce((a, b) => a + b, 0);
      const evaluations = t.filter(
        (e) =>
          e.name === "EvaluateScript" &&
          e.dur &&
          (e.args.data?.url?.includes("visual-runtime-") ||
            e.args.data?.url === "about:srcdoc"),
      );
      traceSummary = {
        evaluations: evaluations.map((e) => ({
          ms: e.dur / 1000,
          threadMs: e.tdur / 1000,
          minorGcMs: t
            .filter(
              (g) =>
                g.name === "MinorGC" &&
                g.tid === e.tid &&
                g.pid === e.pid &&
                g.ts >= e.ts &&
                g.ts < e.ts + e.dur,
            )
            .reduce((sum, g) => sum + g.dur / 1000, 0),
        })),
        layoutMs: total("Layout"),
        styleMs: total("UpdateLayoutTree"),
        minorGcMs: total("MinorGC"),
        majorGcMs: total("MajorGC"),
        longestMinorGcMs: Math.max(0, ...durations("MinorGC")),
        gpuFlushMs: total("CommandBuffer::Flush"),
        gpuFlushCount: durations("CommandBuffer::Flush").length,
        rasterMs: total("RasterDecoderImpl::DoEndRasterCHROMIUM"),
      };
      scripts = t
        .filter(
          (e) =>
            e.name === "ResourceSendRequest" &&
            e.args.data.url.includes("visual-runtime-"),
        )
        .map((e) => {
          const end = t.find(
            (x) =>
              x.name === "ResourceFinish" &&
              x.args.data.requestId === e.args.data.requestId,
          );
          return [
            e.args.data.initiator?.type,
            end?.args.data.encodedDataLength,
            Math.round((end?.ts - e.ts) / 1000),
          ];
        });
    }
    runs.push({
      phase,
      name,
      ttfb: d.ttfb,
      fcp: d.paint.find((e) => e.name === "first-contentful-paint")?.startTime,
      production: at("production-ready"),
      runtime: at("runtime-created"),
      resources: at("resources-ready"),
      first: d.acks[0],
      audio: at("audio-output-signal"),
      drift: sample?.driftMs,
      fps: sample?.fps,
      acks: (delta.length * 1000) / (d.acks.at(-1) - d.acks[0]),
      p95: delta[Math.floor(delta.length * 0.95)],
      switch: d.switchMs,
      summary: d.frames.filter((x) => x === "summary").length,
      frames: d.frames.length,
      inits: events.filter((e) => e.event === "runtime-created").length,
      transferKiB: d.resources.reduce((sum, r) => sum + r[3], 0) / 1024,
      task: d.metrics.TaskDuration * 1000,
      script: d.metrics.ScriptDuration * 1000,
      heap: d.metrics.JSHeapUsedSize / 1048576,
      long: d.tasks.length,
      blocking: d.tasks.reduce((a, b) => a + b[1] - 50, 0),
      traceSummary,
      scripts,
    });
  }
}
const round = (n) => (typeof n === "number" ? Math.round(n * 10) / 10 : n);
if (process.argv.includes("--json"))
  console.log(JSON.stringify(runs, (_, v) => round(v), 2));
else
  for (const width of [393, 1366])
    for (const title of ["nature", "the-weight"])
      for (const temp of ["cold", "warm"])
        for (const phase of ["before", "after"]) {
          const rows = runs.filter(
            (r) =>
              r.phase === phase &&
              r.name.startsWith(width + "-" + title) &&
              r.name.endsWith(temp + ".json"),
          );
          if (!rows.length) continue;
          const stats = Object.keys(rows[0])
            .slice(2, -2)
            .map((key) => {
              const values = rows
                .map((r) => r[key])
                .filter(Number.isFinite)
                .sort((a, b) => a - b);
              return round(values[Math.floor(values.length / 2)]) ?? "-";
            });
          console.log(
            width,
            title,
            temp,
            phase,
            ...stats,
            rows.map((r) => round(r.first)),
            rows[0].scripts,
          );
        }
