// Turns objective evidence about one captured frame (image statistics + runtime probe) into a
// supported hypothesis about why it looks wrong. Distinguishes the quality levels that are easy to
// conflate: code that ran but drew nothing, drew but is not visible, failed to compile shaders, or
// drew something visible. It does not judge artistic quality.
import type { FrameStats } from "./image-analysis.server";
import type { RuntimeEvidence } from "./render.server";

export type FrameDiagnosis = { level: "not-drawn" | "drawn-invisible" | "shader-failed" | "visible"; summary: string; checks: string[] };

export function diagnoseFrame(stats: FrameStats | undefined, runtime: RuntimeEvidence | undefined, errors: string[] = []): FrameDiagnosis | null {
  if (!stats) return null;
  const bad = stats.verdict !== "ok";
  const gl = runtime?.canvases.filter((c) => c.type.startsWith("webgl")) ?? [];
  const canvas2d = runtime?.canvases.filter((c) => c.type === "2d") ?? [];
  if (runtime && (runtime.shaderErrors.length || runtime.programErrors.length))
    return { level: "shader-failed", summary: "A shader failed to compile or link, so the material draws nothing (or black).",
      checks: [...runtime.shaderErrors, ...runtime.programErrors].map((e) => "GPU log: " + e.split("\n").slice(0, 3).join(" ")).slice(0, 4) };
  if (!bad) return { level: "visible", summary: "Visible content was drawn. This says nothing about whether it is correct or beautiful: inspect the image.", checks: [] };
  const checks: string[] = [];
  if (errors.length) checks.push("Runtime errors occurred (listed separately); fix those first.");
  if (runtime && gl.length && runtime.drawCalls === 0) {
    return { level: "not-drawn", summary: `A WebGL canvas exists (${gl.map((c) => `${c.width}×${c.height}`).join(", ")}) but NO draw calls happened for this frame: renderer.render() was not reached.`,
      checks: [...checks,
        "Is render() called in an effect that runs on this frame (e.g. keyed on [frame] or [time]) and AFTER the renderer/scene exist (useLayoutEffect order, refs set)?",
        "Does an early return (missing ref, guard on width/height, try/catch) skip the render?",
        "For a single-frame production the render must happen on the first commit; nothing may wait for time to advance."] };
  }
  if (runtime && gl.length && runtime.drawCalls > 0) {
    return { level: "drawn-invisible", summary: `${runtime.drawCalls} draw call(s) happened but the image is ${stats.verdict} (mean luminance ${stats.meanLuminance.toFixed(1)}/255): geometry was drawn but is not visible.`,
      checks: [...checks,
        "Camera: is the subject inside the frustum (position, lookAt, near/far planes, aspect = width/height)?",
        "Lighting: lit materials (Standard/Phong/Lambert) are black without lights; add key/fill/ambient or use emissive/basic materials for luminous objects (Moon, sky).",
        "Exposure and colour: toneMappingExposure, outputColorSpace, very dark palette or fog colour/density hiding everything.",
        "Faces: back faces culled (side: THREE.DoubleSide for planes seen from behind), inverted normals, objects scaled to zero.",
        "Shaders: gl_FragColor/out colour written? uniforms initialised (resolution, time) before the first draw?"] };
  }
  if (runtime && !gl.length && canvas2d.length) {
    return { level: "drawn-invisible", summary: `A 2D canvas exists but the image is ${stats.verdict}.`,
      checks: [...checks, "Is the canvas drawn on this frame (effect keyed on frame) with its backing size set from width/height?",
        "Is fillStyle/strokeStyle visible against the background? Is the canvas cleared after drawing?"] };
  }
  if (runtime && !runtime.canvases.length && runtime.svgElements === 0 && runtime.elements < 6) {
    return { level: "not-drawn", summary: "No canvas, SVG or meaningful DOM was rendered: the component returned (almost) nothing.",
      checks: [...checks, "Does the component return its markup, and does it fill width × height?", "Did an error boundary replace it (see runtime errors)?"] };
  }
  return { level: "drawn-invisible", summary: `Content exists (${runtime?.svgElements ?? "?"} SVG element(s), ${runtime?.elements ?? "?"} DOM elements) but the image is ${stats.verdict}.`,
    checks: [...checks, "Colours vs background, opacity, visibility, z-order, positions outside the viewBox, zero sizes."] };
}

// Production React builds report errors only by number; these are the ones generated scenes hit.
const REACT_ERRORS: Record<string, string> = {
  "31": "an object (often a three.js object or a Date) was rendered as a React child; render strings/numbers/elements only",
  "62": "a `style` prop was given a string; JSX style must be an object, e.g. style={{ opacity: 0.5 }}",
  "130": "an element type is undefined: a component or import is missing or misspelled (check default vs named import)",
  "152": "a component returned undefined; return markup or null",
  "185": "maximum update depth exceeded: setState is called during render or in an effect without a guard",
  "301": "too many re-renders: setState is called directly in the component body",
  "310": "hooks are called conditionally or in a different order between renders",
};

/** Appends a plain-language explanation to minified React errors so a repair can target the cause. */
export function explainRuntimeError(message: string): string {
  const code = /Minified React error #(\d+)/.exec(message)?.[1];
  return code && REACT_ERRORS[code] && !message.includes(" — meaning: ") ? `${message.split(";")[0]} — meaning: ${REACT_ERRORS[code]}.` : message;
}
