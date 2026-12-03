import { useId, useState } from "react";
import { artworkUrl } from "../../catalogue/artwork";
import { sanitizeAvatar } from "../../catalogue/avatar";
import { MediaUpload } from "./media-upload";
import { adminButton, adminInput, Notice } from "./management-ui";

export function Avatar({ source, title }: { source?: string; title: string }) {
  if (!source) return <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-md bg-accent/15 text-sm font-semibold">{title.charAt(0).toUpperCase()}</span>;
  return <img className="size-9 shrink-0 rounded-md bg-soft object-contain" alt="" src={"data:image/svg+xml;charset=utf-8," + encodeURIComponent(source)} />;
}

export function AvatarEditor({ initial, changed }: { initial: string; changed: () => void }) {
  const [source, setSource] = useState(initial);
  let preview = "";
  let issue = "";
  try { preview = sanitizeAvatar(source); } catch (error) { issue = (error as Error).message; }
  const [uploadError, setUploadError] = useState("");
  return <section className="space-y-3 rounded-xl border border-border p-3">
    <div className="flex items-center gap-3"><Avatar source={preview} title="Avatar" />
      <div><h3 className="text-sm font-semibold">SVG avatar</h3><p className="text-xs text-muted">Upload an SVG to preview how it appears in the catalogue.</p></div>
    </div>
    <details className="rounded-md bg-soft p-2">
      <summary className="cursor-pointer text-sm font-medium">SVG source</summary>
      <label className="mt-2 block text-sm">Paste SVG source
        <textarea className={adminInput + " font-mono"} rows={3} name="avatar" value={source} maxLength={32768}
          onChange={(e) => { setSource(e.target.value); changed(); }} />
      </label>
    </details>
      <label className="block text-sm">Upload SVG
        <input className={adminInput} type="file" accept=".svg,image/svg+xml" onChange={async (e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (!file) return;
          try {
            if (file.size > 32768 || !file.name.toLowerCase().endsWith(".svg")) throw new Error("Choose an SVG file up to 32 KB.");
            const value = await file.text();
            sanitizeAvatar(value);
            setSource(value); setUploadError(""); changed();
          } catch (error) { setUploadError((error as Error).message); }
        }} />
      </label>
      {source && <button type="button" className={adminButton} onClick={() => { setSource(""); setUploadError(""); changed(); }}>Remove avatar</button>}
      {(issue || uploadError) && <Notice>{issue || uploadError}</Notice>}
  </section>;
}

export function ArtworkEditor({ name, label, initial, ratio, changed }: {
  name: string; label: string; initial: string; ratio: string; changed: () => void;
}) {
  const id = useId();
  const [value, setValue] = useState(initial);
  const source = artworkUrl(value);
  return <div className="space-y-2">
    <label className="block text-sm font-medium" htmlFor={id}>{label}</label>
    {source && <img key={source} src={source} alt={label + " preview"} referrerPolicy="no-referrer"
      className="max-h-48 max-w-full rounded-md bg-soft object-cover" style={{ aspectRatio: ratio, width: ratio === "2 / 3" ? "7.5rem" : "15rem" }} />}
    <input type="hidden" name={name} value={value} />
    <p className="text-xs text-muted">Recommended aspect ratio {ratio.replace(" / ", ":")}.</p>
    <MediaUpload artwork disabled={false} onUploaded={(asset) => { setValue("storage:" + asset.path); changed(); }} />
    <details open={!!value && !value.startsWith("storage:")}><summary className="cursor-pointer text-sm text-muted">External image URL</summary>
    <input id={id} type="url" className={adminInput} placeholder="https://…" value={value.startsWith("storage:") ? "" : value}
      onChange={(e) => { setValue(e.target.value); changed(); }} /></details>
    {value && <button type="button" className={adminButton} onClick={() => { setValue(""); changed(); }}>Remove {label.toLowerCase()}</button>}
  </div>;
}
