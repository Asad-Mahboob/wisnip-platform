import { useState } from "react";
import type { Production } from "../production";
import { exportRange, serializeSubtitles, type SubtitleFormat } from "./subtitle-export";

const field = "rounded border border-border bg-page px-2 py-1";

export function SubtitleExport({ production, sceneId }: { production: Production; sceneId: string }) {
  const [scope, setScope] = useState("production");
  const [language, setLanguage] = useState("");
  const [format, setFormat] = useState<SubtitleFormat>("vtt");
  const [start, setStart] = useState("0");
  const [end, setEnd] = useState("");
  const [error, setError] = useState("");
  const total = exportRange(production).end;
  const languages = [...new Set(production.scenes.flatMap((scene) =>
    scene.subtitles.map((track) => track.language)))];
  const selected = languages.includes(language) ? language : languages[0] ?? "";
  return (
    <form className="flex flex-wrap items-center gap-2 border-b border-border p-2 text-xs"
      onSubmit={(event) => {
        event.preventDefault();
        try {
          const range = scope === "range" ? { start: Number(start), end: Number(end || total) }
            : exportRange(production, scope === "scene" ? sceneId : undefined);
          const text = serializeSubtitles(production, range, selected, format);
          if (!(format === "vtt" ? text.slice(8) : text).trim())
            throw new Error("There are no subtitle cues for this range and language.");
          const url = URL.createObjectURL(new Blob([text], {
            type: format === "vtt" ? "text/vtt;charset=utf-8" : "application/x-subrip;charset=utf-8",
          }));
          const link = document.createElement("a");
          link.href = url;
          link.download = `wisnip-${selected}.${format}`;
          link.click();
          window.setTimeout(() => URL.revokeObjectURL(url), 1000);
          setError("");
        } catch (error) {
          setError(error instanceof Error ? error.message : String(error));
        }
      }}>
      <select className={field} aria-label="Subtitle export scope" value={scope} onChange={(e) => setScope(e.target.value)}>
        <option value="production">Entire production</option>
        <option value="scene">Selected scene</option>
        <option value="range">Frame range</option>
      </select>
      {scope === "range" && <>
        <label>Start frame <input className={field} type="number" min={0} max={total - 1}
          value={start} required onChange={(e) => setStart(e.target.value)} /></label>
        <label>End frame (exclusive) <input className={field} type="number" min={1} max={total}
          value={end || total} onChange={(e) => setEnd(e.target.value)} /></label>
      </>}
      <select className={field} aria-label="Subtitle language" value={selected} onChange={(e) => setLanguage(e.target.value)}>
        {!languages.length && <option value="">No subtitle tracks</option>}
        {languages.map((value) => <option key={value}>{value}</option>)}
      </select>
      <select className={field} aria-label="Subtitle export format" value={format}
        onChange={(e) => setFormat(e.target.value === "srt" ? "srt" : "vtt")}>
        <option value="vtt">WebVTT</option>
        <option value="srt">SRT</option>
      </select>
      <button className={field} disabled={!selected}>Download subtitles</button>
      {error && <p role="alert" className="text-red-500">{error}</p>}
    </form>
  );
}
