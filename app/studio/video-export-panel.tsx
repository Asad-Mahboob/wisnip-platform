import { useEffect, useRef, useState } from "react";
import type { Production, ScenePrerender } from "../production";
import { exportRange } from "./subtitle-export";
import type { ExportOptions } from "../export/settings";
import { ImageExport } from "./image-export-panel";

const api = "/admin/export-api";
const field = "rounded border border-border bg-page px-2 py-1";
type Job = { metrics?: { averageFrameMs?: number; averageCaptureMs?: number; encodeMs?: number }; association?: { sceneId: string; fingerprint: string }; ready?: boolean; cancelled?: boolean; error?: string; startedAt: number; phase: string; rendered: number; total: number };

async function exportRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.headers.get("content-type")?.includes("application/json"))
    throw new Error("Sign in again to access the export worker.");
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? "Export request failed.");
  return body;
}

export function VideoExport({ production, sceneId, locked, onAssociate }: {
  production: Production; sceneId: string; locked: boolean;
  onAssociate: (sceneId: string, prerender: ScenePrerender) => Promise<void>;
}) {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [scope, setScope] = useState("production");
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState<number | null>(null);
  const [resolution, setResolution] = useState<ExportOptions["resolution"]>("original");
  const [fps, setFps] = useState(production.settings.fps);
  const [quality, setQuality] = useState(21);
  const [audio, setAudio] = useState(true);
  const [subtitles, setSubtitles] = useState("");
  const [jobId, setJobId] = useState("");
  const [job, setJob] = useState<Job>();
  const [working, setWorking] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [attached, setAttached] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now);
  const runningId = useRef("");
  const total = exportRange(production).end;
  const languages = [...new Set(production.scenes.flatMap((scene) => scene.subtitles.map((track) => track.language)))];
  useEffect(() => {
    const controller = new AbortController();
    exportRequest<{ available: boolean }>(api, { signal: controller.signal }).then(
      (result) => setAvailable(result.available),
      (error) => { if (!controller.signal.aborted) setError(String(error)); },
    );
    return () => {
      controller.abort();
      if (runningId.current) void fetch(`${api}?job=${runningId.current}`, { method: "DELETE", keepalive: true }).catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (!jobId || !working) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const status = await exportRequest<Job>(`${api}?job=${jobId}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setNow(Date.now());
        setJob(status);
        if (status.ready || status.cancelled || status.error) {
          runningId.current = "";
          setWorking(false);
        } else timer = setTimeout(poll, 850);
      } catch (error) {
        if (!controller.signal.aborted) {
          setError(String(error));
          setWorking(false);
        }
      }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [jobId, working]);
  const elapsed = job ? Math.max(0, (now - job.startedAt) / 1000) : 0;
  const remaining = job?.phase === "rendering" && job.rendered > 0
    ? Math.round(elapsed / job.rendered * (job.total - job.rendered)) : null;
  return <form className="space-y-2 border-b border-border p-3 text-xs" onSubmit={async (event) => {
    event.preventDefault();
    setWorking(true);
    setJob(undefined);
    setAttached(false);
    setJobId("");
    setError("");
    try {
      const range = scope === "range" ? { start, end: end ?? total }
        : exportRange(production, scope === "scene" ? sceneId : undefined);
      const options: ExportOptions = { ...range, fps, resolution, crf: quality, audio, subtitles: subtitles || null };
      const { id } = await exportRequest<{ id: string }>(api, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ production, options }),
      });
      runningId.current = id;
      setJobId(id);
    } catch (error) {
      setError(String(error));
      setWorking(false);
    }
  }}>
    {available === false && <p>MP4 export requires Chromium and FFmpeg configured on this server.</p>}
    <fieldset disabled={working || locked || available !== true} className="flex flex-wrap items-center gap-2">
      <select className={field} aria-label="MP4 range" value={scope} onChange={(event) => setScope(event.target.value)}>
        <option value="production">Entire production</option>
        <option value="scene">Selected scene</option>
        <option value="range">Frame range</option>
      </select>
      {scope === "range" && <>
        <label>Start <input className={field + " w-20"} type="number" min={0} max={total - 1} value={start}
          onChange={(event) => setStart(Number(event.target.value))} /></label>
        <label>End (exclusive) <input className={field + " w-20"} type="number" min={1} max={total} value={end ?? total}
          onChange={(event) => setEnd(event.target.value ? Number(event.target.value) : null)} /></label>
      </>}
      <select className={field} aria-label="MP4 resolution" value={resolution}
        onChange={(event) => setResolution(event.target.value as ExportOptions["resolution"])}>
        <option value="original">Original</option><option value="720">720p</option>
        <option value="1080">1080p</option><option value="2160">2160p</option>
      </select>
      <label>FPS <input className={field + " w-16"} type="number" min={1} max={240} value={fps}
        onChange={(event) => setFps(Number(event.target.value))} /></label>
      <label>Quality <select className={field} value={quality} onChange={(event) => setQuality(Number(event.target.value))}>
        <option value={16}>High</option><option value={21}>Standard</option><option value={27}>Compact</option>
      </select></label>
      <label><input type="checkbox" checked={audio} onChange={(event) => setAudio(event.target.checked)} /> Audio</label>
      <select className={field} aria-label="Burned-in subtitles" value={subtitles} onChange={(event) => setSubtitles(event.target.value)}>
        <option value="">No burned-in subtitles</option>
        {languages.map((language) => <option key={language} value={language}>{language}</option>)}
      </select>
      <button className={field}>Start MP4 export</button>
    </fieldset>
    {job && !job.ready && !job.cancelled && !job.error && <div className="flex items-center gap-2">
      <progress max={job.total} value={job.rendered} />
      <span>{job.phase} · {job.rendered}/{job.total} frames · {Math.round(elapsed)}s elapsed
        {remaining !== null ? ` · about ${remaining}s remaining` : ""}
        {job.metrics?.averageFrameMs ? ` · ${job.metrics.averageFrameMs} ms/frame (capture ${job.metrics.averageCaptureMs ?? 0} ms)` : ""}</span>
    </div>}
    {working && jobId && <button type="button" className={field} onClick={async () => {
      try { await exportRequest(`${api}?job=${jobId}`, { method: "DELETE" }); }
      catch (error) { setError(String(error)); }
    }}>Cancel export</button>}
    {job?.ready && <a className={field} href={`${api}?job=${jobId}&download=1`}>Download MP4</a>}
    {job?.ready && job.association && !attached && <button type="button" className={field}
      disabled={attaching || locked} onClick={async () => {
        setAttaching(true);
        try {
          const result = await exportRequest<{ sceneId: string; prerender: ScenePrerender }>(
            `${api}?job=${jobId}`, { method: "PUT" });
          await onAssociate(result.sceneId, result.prerender);
          setAttached(true);
        } catch (error) { setError(String(error)); }
        finally { setAttaching(false); }
      }}>{attaching ? "Uploading prerender…" : "Attach as scene prerender"}</button>}
    {attached && <p>Prerender attached. Select its playback mode in the scene toolbar and save the production.</p>}
    {job?.cancelled && <p>Export cancelled.</p>}
    {(error || job?.error) && <p role="alert" className="text-red-500">{error || job?.error}</p>}
  </form>;
}

/** Unified export: video (MP4) and still images share one worker, progress, cancellation and download path. */
export function ExportPanel(props: Parameters<typeof VideoExport>[0]) {
  // A single-frame production is a still image: it exports as an image, not a video.
  const still = props.production.scenes.reduce((sum, scene) => sum + scene.durationInFrames, 0) <= 1;
  const [tab, setTab] = useState<"video" | "images">(still ? "images" : "video");
  return <div className="border-b border-border">
    <div role="tablist" aria-label="Export type" className="flex gap-1 px-3 pt-2 text-xs">
      {(["video", "images"] as const).map((value) => <button key={value} role="tab" aria-selected={tab === value} type="button"
        className={"rounded-t border border-b-0 border-border px-3 py-1 " + (tab === value ? "bg-page font-medium" : "bg-surface text-muted")}
        onClick={() => setTab(value)}>{value === "video" ? "Video (MP4)" : "Images"}</button>)}
    </div>
    <div hidden={tab !== "video"}><VideoExport {...props} locked={props.locked || tab !== "video"} /></div>
    {still && tab === "images" && <p className="px-3 pt-2 text-xs text-muted">This production is a single frame: export it as PNG (with transparency if needed), JPEG, WebP or SVG.</p>}
    <div hidden={tab !== "images"}><ImageExport production={props.production} sceneId={props.sceneId} locked={props.locked || tab !== "images"} /></div>
  </div>;
}
