import { useRef, useState, useEffect } from "react";
import type { AssetResourceSource } from "../../resources";

export function MediaUpload({ onUploaded, disabled }: {
  onUploaded: (source: AssetResourceSource, category: string, name: string) => void;
  disabled: boolean;
}) {
  const active = useRef<XMLHttpRequest | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [status, setStatus] = useState("");
  useEffect(() => () => active.current?.abort(), []);
  return <div className="space-y-1 rounded border border-border p-2 text-xs">
    <label className="block">Upload asset <input className="w-full" type="file"
      accept=".glb,.png,.jpg,.jpeg,.webp,.ktx2,.wav,.mp3,.ogg,.woff2,.ttf,.mp4"
      disabled={disabled || progress !== null} onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) return;
        if (file.size > 64 * 1024 * 1024) { setStatus("Choose a file of 64 MiB or less."); return; }
        const request = new XMLHttpRequest();
        active.current = request;
        setStatus("Uploading…");
        setProgress(0);
        request.open("POST", "/admin/media-api?" + new URLSearchParams({ filename: file.name }));
        request.responseType = "json";
        request.setRequestHeader("Content-Type", file.type || "application/octet-stream");
        request.upload.onprogress = (upload) => {
          if (upload.lengthComputable) setProgress(upload.loaded / upload.total);
        };
        request.onload = () => {
          if (request.status >= 200 && request.status < 300 && request.response?.source) {
            onUploaded(request.response.source, request.response.category, file.name);
            setStatus("Uploaded. Save to create an immutable resource revision.");
          } else setStatus(request.response?.error ?? "Unable to upload the file.");
        };
        request.onerror = () => setStatus("Upload connection failed.");
        request.onabort = () => setStatus("Upload cancelled.");
        request.onloadend = () => { active.current = null; setProgress(null); };
        request.send(file);
      }} /></label>
    {progress !== null && <div className="flex items-center gap-1">
      <progress value={progress} max={1} /><button type="button" onClick={() => active.current?.abort()}>Cancel</button>
    </div>}
    {status && <p role="status">{status}</p>}
  </div>;
}
