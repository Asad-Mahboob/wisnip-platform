import { memo, useEffect, useRef, useState } from "react";
import type { ProductionRuntime } from "../../runtime/production-runtime";
import type { QualityMode } from "../../runtime/performance/quality-controller";
import { PerformanceRecorder } from "../../runtime/performance/recorder";
import { detectBottlenecks } from "../../runtime/performance/bottlenecks";
import { shaderWarmer } from "../../runtime/visual/shader-warmup";
import { reviewVisualSources } from "../../runtime/performance/visual-source-review";

// Long tasks on this page (the host), over the last 10 seconds.
const longTasks: [number, number][] = [];
let longTaskObserver: PerformanceObserver | null = null;
function observeLongTasks() {
  if (longTaskObserver || typeof PerformanceObserver === "undefined") return;
  try {
    longTaskObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) longTasks.push([entry.startTime, entry.duration]);
      while (longTasks.length > 200) longTasks.shift();
    });
    longTaskObserver.observe({ type: "longtask" });
  } catch { longTaskObserver = null; }
}

type Sample = ReturnType<typeof sample>;
function sample(runtime: ProductionRuntime) {
  const now = performance.now();
  const recent = longTasks.filter(([at]) => now - at < 10_000);
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
  return {
    clock: runtime.clock.getSnapshot(),
    metrics: runtime.getPerformanceSnapshot(),
    quality: runtime.quality.getQuality(),
    mode: runtime.quality.getMode(),
    qualityHold: runtime.quality.getReductionHold(),
    lastQualityChange: runtime.quality.getTransitions().at(-1) ?? null,
    shaders: shaderWarmer().metrics(runtime),
    hostLongTasks: longTaskObserver ? { count: recent.length, totalMs: Math.round(recent.reduce((a, [, d]) => a + d, 0)) } : null,
    // Chrome-only and coarse (page JS heap, not GPU memory).
    jsHeapMb: memory ? Math.round(memory.usedJSHeapSize / 1048576) : null,
  };
}
const button =
  "rounded-lg border border-border px-3 py-2 text-sm hover:bg-soft";
function fmt(value: number | null | undefined, suffix = "") {
  return value == null ? "—" : value.toFixed(1) + suffix;
}
function download(value: unknown) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "wisnip-performance.json";
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export const PerformanceInspector = memo(function PerformanceInspector({
  runtime,
}: {
  runtime: ProductionRuntime;
}) {
  const [open, setOpen] = useState(false);
  const [recording, setRecording] = useState(false);
  const [current, setCurrent] = useState<Sample | null>(null);
  const [history, setHistory] = useState<number[]>([]);
  const [sourceReview, setSourceReview] = useState<ReturnType<typeof reviewVisualSources> | null>(null);
  const recorder = useRef(new PerformanceRecorder<Sample>());
  useEffect(() => {
    recorder.current = new PerformanceRecorder<Sample>();
    setRecording(false);
    setHistory([]);
    setCurrent(null);
    setSourceReview(null);
  }, [runtime]);
  useEffect(() => {
    if (!open && !recording) return;
    observeLongTasks();
    const tick = () => {
      const value = sample(runtime);
      setCurrent(value);
      if (recording) recorder.current.record(performance.now(), value);
      const latency = value.metrics.frames.p95RoundTripMs;
      if (value.clock.status === "playing" && latency !== null)
        setHistory((old) => [...old.slice(-119), latency]);
    };
    tick();
    const timer = window.setInterval(tick, 500);
    return () => window.clearInterval(timer);
  }, [runtime, open, recording]);
  const f = current?.metrics.frames;
  const audio = current?.metrics.audio;
  const resources = current?.metrics.resources;
  const startup = current?.metrics.visualStartup;
  const budget = current
    ? 1000 / (current.clock.fps * current.clock.playbackRate)
    : 33.33;
  const max = Math.max(1, budget, ...history);
  const findings =
    current && current.clock.status === "playing"
      ? detectBottlenecks(
          current.metrics,
          current.clock.fps,
          current.clock.playbackRate,
        )
      : [];
  return (
    <section className="rounded-xl border border-border bg-surface p-4 space-y-4">
      <button
        className="flex w-full items-center justify-between font-medium"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        Performance Inspector{" "}
        <span className="text-sm text-muted">
          {recording ? "Recording · " : ""}
          {open ? "Collapse" : "Expand"}
        </span>
      </button>
      {open && (
        <>
          <div className="flex flex-wrap gap-2 items-center">
            <label className="text-sm">
              Requested quality{" "}
              <select
                className={button + " bg-page"}
                value={current?.mode ?? runtime.quality.getMode()}
                onChange={(e) => {
                  runtime.quality.setMode(e.target.value as QualityMode);
                  setCurrent(sample(runtime));
                }}
              >
                {["auto", "low", "medium", "high", "ultra"].map((q) => (
                  <option key={q} value={q}>
                    {q}
                  </option>
                ))}
              </select>
            </label>
            <span className="text-sm text-muted">
              Effective: {current?.quality.level ?? "—"} ·{" "}
              {current?.quality.renderScale ?? "—"}×
            </span>
            <button
              className={button}
              onClick={() => {
                if (recording) recorder.current.stop();
                else recorder.current.start(performance.now());
                setRecording(!recording);
              }}
            >
              {recording ? "Stop recording" : "Start recording"}
            </button>
            <button
              className={button}
              onClick={() => setSourceReview(reviewVisualSources(runtime.getProduction()))}
            >
              Review scene sources
            </button>
            <button
              className={button}
              onClick={() =>
                download({
                  snapshot: runtime.getPerformanceReport(),
                  recording: recorder.current.report(),
                })
              }
            >
              Export JSON
            </button>
          </div>
          {sourceReview && <div className="space-y-2 text-sm">
            <p className="text-muted">Source hints cover inline scene and layer code. Confirm cost by playing the opening and scene boundaries on the target device.</p>
            {sourceReview.length ? <ul className="list-disc pl-5">
              {sourceReview.map(scene => <li key={scene.index}>
                <strong>{scene.name}</strong>
                <ul className="list-disc pl-5">{scene.advice.map(advice => <li key={advice}>{advice}</li>)}</ul>
              </li>)}
            </ul> : <p>No matching patterns in inline scene or layer code.</p>}
          </div>}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              [
                "Target frame rate",
                fmt(
                  current
                    ? current.clock.fps * current.clock.playbackRate
                    : null,
                  " fps",
                ),
              ],
              ["Host frame scheduling", fmt(f?.hostTickFps ?? null, " fps")],
              ["Acknowledgement rate", fmt(f?.acknowledgementFps, " fps")],
              ["Mean sandbox commit (CPU)", fmt(f?.meanRenderMs, " ms")],
              ["GPU frame time p50 / p95 (measured)", f?.gpuP50Ms == null ? "unavailable" : `${fmt(f.gpuP50Ms)} / ${fmt(f.gpuP95Ms)} ms`],
              ["Frame interval p50 / p95 / p99", f?.intervalP50Ms == null ? "—" : `${fmt(f.intervalP50Ms)} / ${fmt(f.intervalP95Ms)} / ${fmt(f.intervalP99Ms)} ms`],
              ["Longest frame gap", fmt(f?.maxIntervalMs, " ms")],
              ["Presentation delay p95 (estimate)", fmt(f?.presentDelayP95Ms, " ms")],
              ["Draw calls per frame", fmt(f?.drawCallsMean)],
              ["Page shader preparation", current ? `${current.shaders.queued} queued · ${current.shaders.compiling} compiling · ${current.shaders.ready} cached` : "—"],
              ["Shader queue wait (last)", fmt(current?.shaders.last?.queueMs, " ms")],
              ["Shader API submission (last)", fmt(current?.shaders.last?.submissionMs, " ms")],
              ["Shader completion observed (last / max)", current?.shaders.last ? `${fmt(current.shaders.last.completionMs)} / ${fmt(current.shaders.maxCompletionMs)} ms` : "—"],
              ["Sandbox ready from preview start", fmt(startup?.sandboxReadyMs, " ms")],
              ["Visual assets ready from preview start", fmt(startup?.assetsReadyMs, " ms")],
              ["First live frame acknowledged", fmt(startup?.firstRenderedMs, " ms")],
              ["First advancing playback frame acknowledged", fmt(startup?.firstAnimatedMs, " ms")],
              ["Host long tasks (10 s)", current?.hostLongTasks ? `${current.hostLongTasks.count} · ${current.hostLongTasks.totalMs} ms` : "unavailable"],
              ["JS heap (page, estimate)", current?.jsHeapMb == null ? "unavailable" : current.jsHeapMb + " MB"],
              ["Quality reductions", current?.qualityHold ? "held: " + current.qualityHold : current?.lastQualityChange ? `last ${current.lastQualityChange.from}→${current.lastQualityChange.to} (${current.lastQualityChange.reason})` : "—"],
              ["P95 round trip", fmt(f?.p95RoundTripMs, " ms")],
              ["Frame budget", fmt(budget, " ms")],
              ["Replaced requests (window)", f?.replacedFrames ?? "—"],
              ["Audio drift", fmt(audio?.driftMs, " ms")],
              ["Audio resynchronizations", audio?.resynchronizations ?? "—"],
              ["Missing audio buffers", audio?.missingBuffers ?? "—"],
              ["Cached resources", resources?.cachedResources ?? "—"],
              ["Pending resources", resources?.pendingRequests ?? "—"],
              [
                "Resource cache hit rate",
                fmt(
                  resources?.cacheHitRate == null
                    ? null
                    : resources.cacheHitRate * 100,
                  "%",
                ),
              ],
            ].map(([label, value]) => (
              <div
                key={label}
                className="rounded-lg border border-border bg-page p-3"
              >
                <div className="text-xs text-muted">{label}</div>
                <div className="mt-1 font-mono text-lg">{value}</div>
              </div>
            ))}
          </div>
          {!!current?.metrics.sceneEntries.length && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <caption className="mb-2 text-left text-sm">Scene entry and acknowledged playback frames</caption>
                <thead>
                  <tr>
                    <th scope="col">Scene</th>
                    <th scope="col">First acknowledgement</th>
                    <th scope="col">Presented</th>
                    <th scope="col">500 ms</th>
                    <th scope="col">1 s</th>
                    <th scope="col">2 s</th>
                    <th scope="col">5 s</th>
                  </tr>
                </thead>
                <tbody>
                  {current.metrics.sceneEntries.slice(-8).map((entry, index) => (
                    <tr key={entry.sceneId + "-" + index}>
                      <th scope="row">{entry.name}</th>
                      <td>{fmt(entry.firstAckMs, " ms")}</td>
                      <td>{fmt(entry.presentedMs, " ms")}</td>
                      {entry.windows.map(window => <td key={window.durationMs}>{window.acknowledgedFrames}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="rounded-lg border border-border p-3">
            <p className="text-sm">
              Rolling P95 round-trip latency (500 ms sampling)
            </p>
            <svg
              viewBox="0 0 600 120"
              className="w-full text-accent"
              role="img"
              aria-label="Round-trip latency history"
            >
              <line
                x1="0"
                x2="600"
                y1={120 - (110 * budget) / max}
                y2={120 - (110 * budget) / max}
                stroke="currentColor"
                strokeDasharray="4 4"
                opacity="0.5"
              />
              <polyline
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                points={history
                  .map((v, i) => `${(i * 600) / 119},${120 - (110 * v) / max}`)
                  .join(" ")}
              />
            </svg>
            <p className="text-xs text-muted">
              The dashed line marks the frame budget. Acknowledgement rate counts
              committed sandbox frames. Sandbox commit timing measures CPU-side
              work, and round-trip latency includes message delivery.
            </p>
          </div>
          <div>
            <h3 className="text-sm font-medium">Bottleneck indicators</h3>
            {findings.length ? (
              findings.map((f) => (
                <p key={f.code} className="mt-1 text-sm text-amber-500">
                  {f.message}
                </p>
              ))
            ) : (
              <p className="text-sm text-muted">
                {current?.clock.status === "playing"
                  ? "No threshold warnings detected in available samples."
                  : "Play the production to evaluate playback."}
              </p>
            )}
          </div>
          <p className="text-xs text-muted">
            Recording retains the latest 1,200 half-second samples (about 10
            minutes). GPU memory and displayed FPS are not measured.
          </p>
        </>
      )}
    </section>
  );
});
