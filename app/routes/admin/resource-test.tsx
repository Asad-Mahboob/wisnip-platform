import { useEffect, useState } from "react";
import { requireAdmin } from "../../lib/admin.server";
import { ProductionRuntime } from "../../runtime/production-runtime";
import type { RuntimeSnapshot } from "../../runtime/production-runtime";
import { VisualPreview } from "../../runtime/visual/visual-preview";
import { createResourceTest } from "../../runtime/visual/resource-test";
import type { TransportMetrics } from "../../runtime/visual/transport";
import type { PreparedResources } from "../../resources";
export async function loader({ request }: { request: Request }) {
  const { headers } = await requireAdmin(request);
  return new Response(null, { headers });
}
type TestState = { runtime: ProductionRuntime; resources: PreparedResources };
const buttonClass =
  "rounded-lg border border-border bg-surface px-4 py-2 text-sm hover:bg-soft disabled:opacity-50";
export default function ResourceTest() {
  const [test, setTest] = useState<TestState | null>(null),
    [snapshot, setSnapshot] = useState<RuntimeSnapshot | null>(null),
    [metrics, setMetrics] = useState<TransportMetrics | null>(null),
    [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    let runtime: ProductionRuntime | null = null;
    let unsubscribe: (() => void) | null = null;
    async function initialize() {
      try {
        const result = await createResourceTest();
        if (cancelled) return;
        runtime = new ProductionRuntime(result.production);
        runtime.attachResources({ provider: result.provider });
        await runtime.prepare();
        if (cancelled) return;
        const resources = runtime.getPreparedResources();
        if (!resources)
          throw new Error("Production resources were not prepared.");
        unsubscribe = runtime.subscribe(setSnapshot);
        setSnapshot(runtime.getSnapshot());
        setTest({ runtime, resources });
      } catch (e) {
        runtime?.dispose();
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    }
    void initialize();
    return () => {
      cancelled = true;
      unsubscribe?.();
      runtime?.dispose();
    };
  }, []);
  if (error) return <div className="p-6 text-red-500">{error}</div>;
  if (!test || !snapshot)
    return (
      <div className="p-6 text-muted">Preparing character resources...</div>
    );
  const { runtime, resources } = test;
  const clock = snapshot.clock;
  return (
    <div className="space-y-5 p-5">
      <header>
        <h1 className="text-xl font-semibold">Resource System Test</h1>
        <p className="text-sm text-muted">
          One character definition. Two independent 3D instances.
        </p>
      </header>
      <div className="aspect-video w-full overflow-hidden rounded-xl border border-border bg-black">
        <VisualPreview
          runtime={runtime}
          resources={resources}
          onMetrics={setMetrics}
        />
      </div>
      <section className="space-y-4 rounded-xl border border-border bg-surface p-4">
        <input
          type="range"
          min={0}
          max={clock.durationInFrames - 1}
          step={1}
          value={clock.frame}
          onChange={(e) => runtime.seekFrame(Number(e.target.value))}
          className="w-full accent-accent"
        />
        <div className="flex flex-wrap items-center gap-3">
          <button
            className={buttonClass}
            onClick={() =>
              void runtime.toggle().catch((e) => setError(String(e)))
            }
          >
            {clock.status === "playing" ? "Pause" : "Play"}
          </button>
          <button className={buttonClass} onClick={() => runtime.stop()}>
            Reset
          </button>
          <span>
            {clock.time.toFixed(2)}s / {clock.durationInSeconds}s
          </span>
          <select
            className={buttonClass}
            value={clock.playbackRate}
            onChange={(e) => runtime.setPlaybackRate(Number(e.target.value))}
          >
            {[0.25, 0.5, 1, 1.5, 2].map((rate) => (
              <option key={rate} value={rate}>
                {rate}x
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap gap-2">
          {["Walking", "Running", "Turning", "Sitting", "Joint control"].map(
            (label, i) => (
              <button
                key={label}
                className={buttonClass}
                onClick={() => runtime.seek(i * 6)}
              >
                {label}
              </button>
            ),
          )}
        </div>
      </section>
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { label: "Resource references", value: resources.size },
          { label: "Character instances", value: 2 },
          {
            label: "Registered modules",
            value: metrics?.registeredModules ?? 0,
          },
          { label: "Rendered frames", value: metrics?.renderedFrames ?? 0 },
          { label: "Submitted frames", value: metrics?.submittedFrames ?? 0 },
          { label: "Replaced frames", value: metrics?.replacedFrames ?? 0 },
          {
            label: "Render time",
            value: (metrics?.lastRenderTimeMs ?? 0).toFixed(2) + " ms",
          },
          {
            label: "Round-trip time",
            value: (metrics?.lastRoundTripMs ?? 0).toFixed(2) + " ms",
          },
        ].map((item) => (
          <div
            key={item.label}
            className="rounded-xl border border-border bg-surface p-4"
          >
            <div className="text-xs text-muted">{item.label}</div>
            <div className="mt-2 text-xl font-semibold tabular-nums">
              {item.value}
            </div>
          </div>
        ))}
      </section>
    </div>
  );
}
