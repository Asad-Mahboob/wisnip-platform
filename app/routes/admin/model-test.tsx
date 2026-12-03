import { useEffect, useState } from "react";
import { data, type LoaderFunctionArgs } from "react-router";
import { Play, Pause, Square, Box, Activity } from "lucide-react";
import { requireAdmin } from "../../lib/admin.server";
import { ProductionRuntime, type RuntimeSnapshot, type ProductionLifecycle } from "../../runtime/production-runtime";
import { VisualPreview } from "../../runtime/visual/visual-preview";
import { createModelTest } from "../../runtime/visual/model-test";
import type { TransportMetrics } from "../../runtime/visual/transport";
import type { PreparedResources, AssetUrlResolver } from "../../resources";

export async function loader({ request }: LoaderFunctionArgs) {
  const { headers } = await requireAdmin(request);
  return data(null, { headers });
}
type Session = { runtime: ProductionRuntime; resources: PreparedResources; resolveAssetUrl: AssetUrlResolver };
export default function ModelTestPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [snapshot, setSnapshot] = useState<RuntimeSnapshot | null>(null);
  const [metrics, setMetrics] = useState<TransportMetrics | null>(null);
  const [lifecycle, setLifecycle] = useState<ProductionLifecycle | null>(null);
  const [visualReady, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = visualReady && lifecycle?.status === "ready";
  useEffect(() => {
    const test = createModelTest();
    const runtime = new ProductionRuntime(test.production, undefined, { requireVisual: true });
    let cancelled = false;
    const unsubscribe = runtime.subscribe(s => { if (!cancelled) setSnapshot(s); });
    const unsubscribeLifecycle = runtime.subscribeLifecycle(s => { if (!cancelled) setLifecycle(s); });
    async function initialize() {
      try {
        runtime.attachResources({ provider: test.provider });
        await runtime.prepare();
        if (cancelled) return;
        const resources = runtime.getPreparedResources();
        if (!resources) throw new Error("Resources were not prepared.");
        setSnapshot(runtime.getSnapshot());
        setSession({ runtime, resources, resolveAssetUrl: test.resolveAssetUrl });
      } catch (error) { if (!cancelled) setError(error instanceof Error ? error.message : String(error)); }
    }
    void initialize();
    return () => { cancelled = true; unsubscribe(); unsubscribeLifecycle(); runtime.dispose(); test.dispose(); };
  }, []);
  async function togglePlayback() {
    if (!session || !ready) return;
    try { await session.runtime.toggle(); } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
  }
  const clock = snapshot?.clock;
  const playing = clock?.status === "playing";
  const buttonClass = "inline-flex items-center justify-center gap-2 rounded-lg border border-border bg-surface px-4 py-2 text-sm hover:bg-soft disabled:opacity-40 disabled:cursor-not-allowed";
  return (
    <div className="p-5 sm:p-8">
      <header className="mb-6">
        <div className="flex items-center gap-3"><Box className="h-6 w-6 text-accent"/><h1 className="text-2xl font-semibold">3D Model Runtime</h1></div>
        <p className="mt-2 text-sm text-muted">Binary loading, skeletal instances, animation sampling and procedural control.</p>
      </header>
      {(error || lifecycle?.error) && <div className="mb-4 rounded-lg border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-500">{error || lifecycle?.error}</div>}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_300px]">
        <section className="overflow-hidden rounded-xl border border-border bg-surface">
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <span className="text-sm font-medium">Production preview</span>
            <span className={`text-xs ${ready ? "text-emerald-500" : "text-muted"}`}>{ready ? "Ready" : lifecycle?.status === "error" ? "Failed" : "Preparing models"}</span>
          </div>
          <div className="aspect-video bg-black">{session && <VisualPreview runtime={session.runtime} resources={session.resources} resolveAssetUrl={session.resolveAssetUrl} onMetrics={setMetrics} onReady={setReady}/>}</div>
          <div className="space-y-4 p-4">
            <input type="range" min={0} max={Math.max(0,(clock?.durationInFrames ?? 1)-1)} step={1} value={clock?.frame ?? 0} disabled={!ready} onChange={event=>session?.runtime.seekFrame(Number(event.target.value))} className="w-full accent-current"/>
            <div className="flex flex-wrap items-center gap-3">
              <button className={buttonClass} disabled={!ready} onClick={()=>void togglePlayback()}>{playing ? <Pause size={16}/> : <Play size={16}/>} {playing ? "Pause" : "Play"}</button>
              <button className={buttonClass} disabled={!ready} onClick={()=>session?.runtime.stop()}><Square size={15}/>Stop</button>
              <span className="text-sm tabular-nums text-muted">{(clock?.time ?? 0).toFixed(2)} / {(clock?.durationInSeconds ?? 30).toFixed(2)}s</span>
              <select className={buttonClass} value={clock?.playbackRate ?? 1} disabled={!ready} onChange={event=>session?.runtime.setPlaybackRate(Number(event.target.value))}>{[0.25,0.5,1,1.5,2,4].map(rate=><option key={rate} value={rate}>{rate}x</option>)}</select>
            </div>
            <div className="flex flex-wrap gap-2">{[0,5,10,15,20,25].map(time=><button key={time} className={buttonClass} disabled={!ready} onClick={()=>session?.runtime.seek(time)}>{time}s</button>)}</div>
          </div>
        </section>
        <aside className="rounded-xl border border-border bg-surface p-4">
          <div className="mb-5 flex items-center gap-2"><Activity size={18}/><h2 className="font-medium">Runtime diagnostics</h2></div>
          <dl className="space-y-4 text-sm">{[
            ["Production lifecycle",lifecycle?.status ?? "idle"],
            ["Visual readiness",session?.runtime.getVisualState() ?? "waiting"],
            ["Model resources",session?.resources.size ?? 0], ["Expected instances",2], ["Current frame",clock?.frame ?? 0], ["Playback state",clock?.status ?? "idle"], ["Submitted frames",metrics?.submittedFrames ?? 0], ["Acknowledged frames",metrics?.renderedFrames ?? 0], ["Replaced frames",metrics?.replacedFrames ?? 0], ["Render commit",`${(metrics?.lastRenderTimeMs ?? 0).toFixed(2)} ms`], ["Round trip",`${(metrics?.lastRoundTripMs ?? 0).toFixed(2)} ms`]
          ].map(([label,value])=><div key={label} className="flex items-center justify-between gap-3"><dt className="text-muted">{label}</dt><dd className="font-medium tabular-nums">{value}</dd></div>)}</dl>
          <div className="mt-6 rounded-lg bg-soft p-3 text-xs leading-relaxed text-muted">Both instances use the same binary model resource. Instance A samples an embedded animation clip. Instance B directly manipulates its skeleton using production code.</div>
        </aside>
      </div>
    </div>
  );
}
