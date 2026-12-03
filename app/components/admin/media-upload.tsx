import { useRef, useState, useEffect } from "react";
import type { AssetResourceSource } from "../../resources";

export function MediaUpload({ onUploaded, disabled, artwork = false }: {
  onUploaded: (source: AssetResourceSource, category: string, name: string) => void;
  disabled: boolean;
  artwork?: boolean;
}) {
  const active = useRef<XMLHttpRequest | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [status, setStatus] = useState("");
  useEffect(() => () => active.current?.abort(), []);
  function upload(file: File) {
    if (disabled || active.current) return;
    if (artwork && !/\.(png|jpe?g|webp)$/i.test(file.name)) { setStatus("Choose a PNG, JPEG or WebP image."); return; }
    const limit = artwork ? 12 : 64;
    if (file.size > limit * 1024 * 1024) { setStatus(`Choose a file of ${limit} MiB or less.`); return; }
    const request = new XMLHttpRequest();
    active.current = request;
    setStatus("Uploading…");
    setProgress(0);
    request.open("POST", "/admin/media-api?" + new URLSearchParams({ filename: file.name, ...(artwork ? { use: "artwork" } : {}) }));
    request.responseType = "json";
    request.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    request.upload.onprogress = (upload) => {
      if (upload.lengthComputable) setProgress(upload.loaded / upload.total);
    };
    request.onload = () => {
      if (request.status >= 200 && request.status < 300 && request.response?.source) {
        onUploaded(request.response.source, request.response.category, file.name);
        setStatus(artwork ? "Uploaded. Save the draft to use this image." : "Uploaded. Save to create an immutable resource revision.");
      } else setStatus(request.response?.error ?? "Unable to upload the file.");
    };
    request.onerror = () => setStatus("Upload connection failed.");
    request.onabort = () => setStatus("Upload cancelled.");
    request.onloadend = () => { active.current = null; setProgress(null); };
    request.send(file);
  }
  return <div className={artwork
    ? "space-y-2 rounded-xl border border-dashed border-border bg-page p-4 text-sm"
    : "space-y-1 rounded border border-border p-2 text-xs"}
    onDragOver={artwork ? (event) => event.preventDefault() : undefined}
    onDrop={artwork ? (event) => {
      event.preventDefault();
      const file = event.dataTransfer.files[0];
      if (file) upload(file);
    } : undefined}>
    <label className="block">{artwork ? "Upload image" : "Upload asset"} <input className="w-full" type="file"
      accept={artwork ? ".png,.jpg,.jpeg,.webp" : ".glb,.png,.jpg,.jpeg,.webp,.ktx2,.wav,.mp3,.ogg,.woff2,.ttf,.mp4"}
      disabled={disabled || progress !== null} onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) upload(file);
      }} /></label>
    {artwork && <p className="text-xs text-muted">Drop a PNG, JPEG or WebP here, or choose a file up to 12 MiB.</p>}
    {progress !== null && <div className="flex items-center gap-1">
      <progress aria-label="Upload progress" value={progress} max={1} /><button type="button" onClick={() => active.current?.abort()}>Cancel</button>
    </div>}
    {status && <p role="status">{status}</p>}
  </div>;
}
