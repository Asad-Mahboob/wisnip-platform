import { useEffect, useMemo, useState } from "react";
import type { PreviewResolution } from "../../runtime/visual/resolution";

// Keep display density out of the resource document and public quality history.
export function usePreviewResolution() {
  const [mode, setMode] = useState<PreviewResolution>("standard");
  const [dpr, setDpr] = useState(1);
  useEffect(() => {
    const update = () => setDpr(window.devicePixelRatio || 1);
    update();
    const query = matchMedia(`(resolution: ${dpr}dppx)`);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, [dpr]);
  const settings = useMemo(() => ({ mode, dpr }), [mode, dpr]);
  return { settings, setMode };
}

export function PreviewResolutionSelect({ value, className }: {
  value: ReturnType<typeof usePreviewResolution>;
  className: string;
}) {
  return (
    <select aria-label="Preview resolution" className={className} value={value.settings.mode}
      title="Resolution relative to display pixels. Limited to 4096 pixels per side and 8 megapixels."
      onChange={(event) => value.setMode(event.target.value as PreviewResolution)}>
      <option value="adaptive">Adaptive</option>
      <option value="standard">Standard (1×)</option>
      <option value="high">High (1.5×)</option>
      <option value="ultra">Ultra (2×)</option>
    </select>
  );
}
