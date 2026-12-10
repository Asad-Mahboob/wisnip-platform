import { useEffect, useRef, useState } from "react";
import type { Production } from "../production";
import { exportRange } from "./subtitle-export";

const api = "/admin/export-api";
const field = "rounded border border-border bg-page px-2 py-1";
type Kind = "frame" | "range" | "sequence" | "contact-sheet" | "states";
type Format = "png" | "jpeg" | "webp" | "svg";
type Job = { ready?: boolean; cancelled?: boolean; error?: string; startedAt: number; phase: string; rendered: number; total: number;
  file?: { name: string; mimeType: string }; images?: { name: string; mimeType: string; bytes: number }[]; notes?: string[];
  savedResources?: { name: string; resourceId: string }[] };

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.headers.get("content-type")?.includes("application/json")) throw new Error("Sign in again to access the export worker.");
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? "Export request failed.");
  return body;
}

/** One interaction state per line: "Label: click #play; fill input[type=range]=0.6; wait 400". */
function parseStates(text: string) {
  return text.split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 12).map((line) => {
    const [label, steps = ""] = line.includes(":") ? [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1)] : [line, ""];
    const actions = steps.split(";").map((s) => s.trim()).filter(Boolean).map((step) => {
      const wait = /^wait\s+(\d+)$/i.exec(step);
      if (wait) return { type: "wait" as const, ms: Math.min(5000, Number(wait[1])) };
      const fill = /^fill\s+(.+?)=(.*)$/i.exec(step);
      if (fill) return { type: "fill" as const, selector: fill[1].trim(), value: fill[2].trim() };
      const press = /^press\s+(\S+)\s+(.+)$/i.exec(step);
      if (press) return { type: "press" as const, key: press[1], selector: press[2].trim() };
      return { type: "click" as const, selector: step.replace(/^click\s+/i, "") };
    });
    return { label: label.trim().slice(0, 80) || "state", actions };
  });
}

export function ImageExport({ production, sceneId, locked }: { production: Production; sceneId: string; locked: boolean }) {
  const scene = exportRange(production, sceneId);
  const total = exportRange(production).end;
  const interactive = production.settings.mode !== "timeline";
  const [available, setAvailable] = useState<boolean | null>(null);
  const [kind, setKind] = useState<Kind>("frame");
  const [frame, setFrame] = useState(scene.start);
  const [start, setStart] = useState(scene.start);
  const [end, setEnd] = useState(scene.end);
  const [every, setEvery] = useState(production.settings.fps);
  const [count, setCount] = useState(12);
  const [format, setFormat] = useState<Format>("png");
  const [quality, setQuality] = useState(92);
  const [scale, setScale] = useState(1);
  const [background, setBackground] = useState<"default" | "transparent" | "colour">("default");
  const [colour, setColour] = useState("#ffffff");
  const [colorScheme, setColorScheme] = useState<"" | "light" | "dark">("");
  const [subtitles, setSubtitles] = useState("");
  const [states, setStates] = useState("Initial\nAfter play: click button");
  const [jobId, setJobId] = useState("");
  const [job, setJob] = useState<Job>();
  const [working, setWorking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now);
  const runningId = useRef("");
  const languages = [...new Set(production.scenes.flatMap((s) => s.subtitles.map((t) => t.language)))];

  useEffect(() => {
    const controller = new AbortController();
    request<{ images?: boolean }>(api, { signal: controller.signal }).then((r) => setAvailable(!!r.images), (e) => { if (!controller.signal.aborted) setError(String(e)); });
    return () => {
      controller.abort();
      if (runningId.current) void fetch(`${api}?job=${runningId.current}`, { method: "DELETE", keepalive: true }).catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (!jobId || !working) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const status = await request<Job>(`${api}?job=${jobId}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setNow(Date.now()); setJob(status);
        if (status.ready || status.cancelled || status.error) { runningId.current = ""; setWorking(false); }
        else timer = setTimeout(poll, 800);
      } catch (e) { if (!controller.signal.aborted) { setError(String(e)); setWorking(false); } }
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [jobId, working]);

  const width = Math.round(production.settings.width * scale), height = Math.round(production.settings.height * scale);
  const rangeFrames = kind === "range" ? Math.ceil(Math.max(0, end - start) / Math.max(1, every)) : kind === "sequence" ? count : 1;
  const elapsed = job ? Math.max(0, (now - job.startedAt) / 1000) : 0;
  const remaining = job?.phase === "rendering" && job.rendered > 0 ? Math.round(elapsed / job.rendered * (job.total - job.rendered)) : null;

  return <form className="space-y-2 p-3 text-xs" onSubmit={async (event) => {
    event.preventDefault();
    setWorking(true); setJob(undefined); setJobId(""); setError("");
    try {
      const options = { kind, frame, start, end, every, count, format, quality, scale, transparent: background === "transparent",
        ...(background === "colour" ? { background: colour } : {}), ...(colorScheme ? { colorScheme } : {}), subtitles: subtitles || null,
        ...(kind === "states" ? { states: parseStates(states) } : {}) };
      const { id } = await request<{ id: string }>(api, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "images", production, options }) });
      runningId.current = id; setJobId(id);
    } catch (e) { setError(String(e)); setWorking(false); }
  }}>
    {available === false && <p>Image export requires Chromium configured on this server.</p>}
    <fieldset disabled={working || locked || available !== true} className="flex flex-wrap items-center gap-2">
      <select className={field} aria-label="Image export kind" value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
        <option value="frame">Single frame</option>
        <option value="range">Frame range (every Nth)</option>
        <option value="sequence">Evenly spaced sequence</option>
        <option value="contact-sheet">Contact sheet</option>
        {interactive && <option value="states">Interactive states</option>}
      </select>
      {(kind === "frame" || kind === "states") && <label>Frame <input className={field + " w-20"} type="number" min={0} max={total - 1} value={frame}
        onChange={(e) => setFrame(Number(e.target.value))} /></label>}
      {(kind === "range" || kind === "sequence" || kind === "contact-sheet") && <>
        <label>Start <input className={field + " w-20"} type="number" min={0} max={total - 1} value={start} onChange={(e) => setStart(Number(e.target.value))} /></label>
        <label>End <input className={field + " w-20"} type="number" min={1} max={total} value={end} onChange={(e) => setEnd(Number(e.target.value))} /></label>
        <button type="button" className={field} onClick={() => { setStart(scene.start); setEnd(scene.end); }}>Scene</button>
        <button type="button" className={field} onClick={() => { setStart(0); setEnd(total); }}>All</button>
      </>}
      {kind === "range" && <label>Every <input className={field + " w-16"} type="number" min={1} max={600} value={every} onChange={(e) => setEvery(Number(e.target.value))} /> frames</label>}
      {(kind === "sequence" || kind === "contact-sheet") && <label>Frames <input className={field + " w-16"} type="number" min={2} max={120} value={count} onChange={(e) => setCount(Number(e.target.value))} /></label>}
      {kind !== "contact-sheet" && <select className={field} aria-label="Image format" value={format} onChange={(e) => setFormat(e.target.value as Format)}>
        <option value="png">PNG (lossless)</option><option value="jpeg">JPEG</option><option value="webp">WebP</option>
        <option value="svg">SVG (vector frames only)</option>
      </select>}
      {(format === "jpeg" || format === "webp") && kind !== "contact-sheet" && <label>Quality <input className={field + " w-16"} type="number" min={1} max={100} value={quality}
        onChange={(e) => setQuality(Number(e.target.value))} /></label>}
      <select className={field} aria-label="Resolution" value={scale} onChange={(e) => setScale(Number(e.target.value))}>
        {[0.25, 0.5, 1, 2, 3, 4].map((s) => <option key={s} value={s}>{s}× ({Math.round(production.settings.width * s)}×{Math.round(production.settings.height * s)})</option>)}
      </select>
      <select className={field} aria-label="Background" value={background} onChange={(e) => setBackground(e.target.value as typeof background)}>
        <option value="default">Production background</option>
        <option value="transparent" disabled={format === "jpeg"}>Transparent</option>
        <option value="colour">Colour (e.g. edition page)</option>
      </select>
      {background === "colour" && <input type="color" aria-label="Background colour" value={colour} onChange={(e) => setColour(e.target.value)} />}
      <select className={field} aria-label="Colour scheme" value={colorScheme} onChange={(e) => setColorScheme(e.target.value as typeof colorScheme)}>
        <option value="">Default scheme</option><option value="light">Light</option><option value="dark">Dark</option>
      </select>
      <select className={field} aria-label="Burned-in subtitles" value={subtitles} onChange={(e) => setSubtitles(e.target.value)}>
        <option value="">No subtitles</option>{languages.map((l) => <option key={l} value={l}>{l}</option>)}
      </select>
      <button className={field}>Export images</button>
    </fieldset>
    {kind === "states" && <label className="block">States — one per line, "Label: click selector; fill selector=value; press Enter selector; wait 300". Each starts from the initial state.
      <textarea className={field + " mt-1 block h-20 w-full font-mono"} value={states} onChange={(e) => setStates(e.target.value)} disabled={working || locked} /></label>}
    <p className="text-muted">{width * Math.min(1, 4096 / Math.max(width, height)) | 0}×{height * Math.min(1, 4096 / Math.max(width, height)) | 0} px
      {kind === "range" || kind === "sequence" ? ` · ${rangeFrames} file(s), delivered as ZIP` : ""}
      {format === "svg" ? " · SVG is produced only when the frame is pure vector (no canvas/WebGL, video or images)." : ""}</p>
    {job && !job.ready && !job.cancelled && !job.error && <div className="flex items-center gap-2">
      <progress max={job.total} value={job.rendered} />
      <span>{job.phase} · {job.rendered}/{job.total} · {Math.round(elapsed)} s elapsed{remaining !== null ? ` · about ${remaining} s remaining` : ""}</span>
    </div>}
    {working && jobId && <button type="button" className={field} onClick={() => request(`${api}?job=${jobId}`, { method: "DELETE" }).catch((e) => setError(String(e)))}>Cancel export</button>}
    {job?.ready && <div className="flex flex-wrap items-center gap-2">
      <a className={field} href={`${api}?job=${jobId}&download=1`}>Download {job.file?.name}</a>
      {job.images?.some((i) => i.mimeType !== "image/svg+xml") && !job.savedResources && <button type="button" className={field} disabled={saving}
        onClick={async () => { setSaving(true); try { const r = await request<{ saved: { name: string; resourceId: string }[] }>(`${api}?job=${jobId}&save=resources`, { method: "PUT" });
          setJob({ ...job, savedResources: r.saved }); } catch (e) { setError(String(e)); } finally { setSaving(false); } }}>
        {saving ? "Saving…" : `Save ${Math.min(24, job.images.length)} image(s) to the Resource Library`}</button>}
      {job.savedResources && <span>Saved {job.savedResources.length} resource(s) to the Resource Library.</span>}
    </div>}
    {job?.notes?.length ? <ul className="text-muted">{job.notes.map((n, i) => <li key={i}>{n}</li>)}</ul> : null}
    {job?.cancelled && <p>Export cancelled.</p>}
    {(error || job?.error) && <p role="alert" className="text-red-500">{error || job?.error}</p>}
  </form>;
}
