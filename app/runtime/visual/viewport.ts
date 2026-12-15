import type { PreviewResolution } from "./resolution";
import type { ProductionSettings, ResponsiveSettings } from "../../production/types";

/**
 * Responsive productions.
 *
 * A fixed production renders at its authored `width` × `height` and is scaled
 * to fit (letterboxed, never cropped or stretched). A production whose
 * settings carry `responsive` instead renders a stage shaped like the space it
 * is shown in: the stage keeps the authored canvas's *area* (so the pixel
 * budget, line weights and type sizes stay comparable) and takes the
 * container's aspect ratio, clamped to the authored range. Outside that range
 * the stage stops at the nearest supported ratio and is letterboxed.
 *
 * Authored code reads the result from `ctx.width` / `ctx.height` and from
 * `ctx.viewport`, which also carries the overlay safe area: the insets, in
 * stage units, that platform controls cover (the subject row, the caption and
 * actions, the seekbar). Backgrounds bleed to the stage edges; text and
 * interactive elements stay inside the safe area.
 */

export type SafeArea = { top: number; right: number; bottom: number; left: number };

export type VisualViewport = {
  /** Stage size in authoring units; equal to `ctx.width` / `ctx.height`. */
  width: number;
  height: number;
  aspect: number;
  orientation: "portrait" | "landscape" | "square";
  /** False for fixed productions: the stage is always the authored canvas. */
  responsive: boolean;
  /** The authored reference canvas. */
  designWidth: number;
  designHeight: number;
  /** Insets covered by platform overlays, in stage units. */
  safeArea: SafeArea;
  /** CSS pixels the stage occupies on screen, and CSS pixels per stage unit. */
  displayWidth: number;
  displayHeight: number;
  displayScale: number;
  /** Set only by the resource authoring host, never by a production document. */
  previewResolution?: { mode: PreviewResolution; dpr: number };
};

export const noSafeArea: SafeArea = Object.freeze({ top: 0, right: 0, bottom: 0, left: 0 });

/** Supported aspect range for Flow (width / height); see docs/flow-playback/authoring.md. */
export const flowAspectRange = { minAspect: 0.45, maxAspect: 1.8 } as const;

export function responsiveRange(settings: ProductionSettings): ResponsiveSettings | null {
  const range = settings.responsive;
  if (!range) return null;
  const min = Math.max(0.2, Math.min(range.minAspect, range.maxAspect));
  const max = Math.min(5, Math.max(range.minAspect, range.maxAspect));
  return { minAspect: min, maxAspect: max };
}

const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);

/** The stage for a container of `box` CSS pixels (the authored canvas for fixed productions). */
export function stageSize(settings: ProductionSettings, box?: { width: number; height: number }) {
  const range = responsiveRange(settings);
  if (!range || !box || !(box.width > 0 && box.height > 0)) return { width: settings.width, height: settings.height };
  const aspect = Math.min(range.maxAspect, Math.max(range.minAspect, box.width / box.height));
  const area = settings.width * settings.height;
  const width = even(Math.sqrt(area * aspect));
  return { width, height: even(width / aspect) };
}

/** Maps overlay insets (CSS pixels of the container) to stage units for a contain-fitted stage. */
export function stageViewport(
  settings: ProductionSettings,
  stage: { width: number; height: number },
  box?: { width: number; height: number },
  insets?: SafeArea,
  previewResolution?: VisualViewport["previewResolution"],
): VisualViewport {
  const fits = !!box && box.width > 0 && box.height > 0;
  const scale = fits ? Math.min(box.width / stage.width, box.height / stage.height) : 1;
  const offsetX = fits ? (box.width - stage.width * scale) / 2 : 0;
  const offsetY = fits ? (box.height - stage.height * scale) / 2 : 0;
  const inset = (value: number | undefined, offset: number) =>
    Math.max(0, Math.round(((value ?? 0) - offset) / scale));
  const aspect = stage.width / stage.height;
  return {
    width: stage.width,
    height: stage.height,
    aspect: Math.round(aspect * 1e4) / 1e4,
    orientation: Math.abs(aspect - 1) < 0.02 ? "square" : aspect < 1 ? "portrait" : "landscape",
    responsive: !!responsiveRange(settings),
    designWidth: settings.width,
    designHeight: settings.height,
    safeArea: fits && insets ? {
      top: inset(insets.top, offsetY), right: inset(insets.right, offsetX),
      bottom: inset(insets.bottom, offsetY), left: inset(insets.left, offsetX),
    } : noSafeArea,
    displayWidth: Math.round(stage.width * scale),
    displayHeight: Math.round(stage.height * scale),
    displayScale: Math.round(scale * 1e4) / 1e4,
    // An opaque frame can report a different DPR. Only the resource editor
    // supplies this host measurement. Production settings never supply it.
    ...(previewResolution ? { previewResolution } : {}),
  };
}

/** Viewport for contexts built without a display (exports, tests): the authored canvas. */
export function authoredViewport(settings: ProductionSettings): VisualViewport {
  return stageViewport(settings, { width: settings.width, height: settings.height });
}

export function viewportKey(viewport: VisualViewport) {
  const { width, height, safeArea: s, displayScale } = viewport;
  return [width, height, s.top, s.right, s.bottom, s.left, displayScale].join(",");
}

/**
 * Flow authoring reference (docs/flow-playback/authoring.md). One production made
 * on this canvas with `settings.responsive = flowAspectRange` serves phones and
 * desktop panels; its stage keeps this area at every aspect ratio.
 */
export const flowReferenceCanvas = { width: 1080, height: 1350 } as const;

/**
 * Fallback for code that ignores props.viewport.safeArea: the largest box, in stage units around a
 * point `offsetY` above the stage centre, that is clear of overlays on every supported surface
 * (phones down to 320 × 568, tablets, desktop panels). Measured clear space ranges from 962 × 893
 * (smallest phone) to 1080 × 1184 (1920 × 1080 desktop); prefer the measured safe area.
 */
export const flowCoreComposition = { width: 840, height: 800, offsetY: -100 } as const;

/**
 * A platform overlay that covers only part of the surface: CSS px anchored to its edges, or a
 * CSS length such as calc(50% - 32px) for overlays centred on it.
 */
export type OverlayZone = {
  label: string;
  top?: number | string; right?: number | string; bottom?: number | string; left?: number | string;
  width?: number; height?: number;
};

export type ViewportPreset = {
  id: string;
  label: string;
  /** CSS pixel size of the surface the production fills; absent: the authored canvas. */
  width?: number;
  height?: number;
  /** Full-width platform overlays measured on that surface, CSS pixels (sent to productions). */
  safeArea?: SafeArea;
  /** Partial overlays to keep essential content clear of (Studio guides and documentation only). */
  zones?: readonly OverlayZone[];
};

/**
 * Phone overlays (measured at 320-430 px wide; identical in CSS px at every size). Bottom up:
 * seekbar 0-28 (a 3 px line at the edge), navigation pill 30-82, caption row 92-152 (title,
 * compact Explore); env(safe-area-inset-bottom) adds to all of them on devices that have one.
 */
const phoneSafeArea: SafeArea = { top: 56, right: 0, bottom: 152, left: 0 };
const phoneZones: readonly OverlayZone[] = [
  // Like, save, share (+ transcript): a 44 px column, 14 px from the right edge, above the caption row.
  { label: "Actions", right: 14, bottom: 160, width: 44, height: 218 },
  // Up to two subtitle lines above the caption, clear of the actions column.
  { label: "Subtitles", left: 14, right: 70, bottom: 160, height: 64 },
  // Only while paused: the audio control above a 64 px play button centred on the surface.
  { label: "Paused", left: "calc(50% - 32px)", top: "calc(50% - 90px)", width: 64, height: 122 },
];
/** Desktop panels from 1024 px wide, where the actions pill shares the Summary's caption row (62 px below that). */
const desktopSafeArea: SafeArea = { top: 60, right: 0, bottom: 72, left: 0 };
const desktopZones: readonly OverlayZone[] = [
  { label: "Subtitles", left: 16, right: 16, bottom: 76, height: 64 },
];

/**
 * Surfaces measured in the running Flow (scripts/verify/responsive-preview.mjs).
 * The phone bottom reserves the caption row (two title lines, Explore), the navigation
 * pill and the seekbar beneath it; desktop sizes are the Summary panel.
 */
export const viewportPresets: readonly ViewportPreset[] = [
  { id: "authored", label: "Authored canvas" },
  { id: "phone", label: "Flow phone · 393 × 789", width: 393, height: 789, safeArea: phoneSafeArea, zones: phoneZones },
  { id: "phone-compact", label: "Flow small phone · 320 × 505", width: 320, height: 505, safeArea: phoneSafeArea, zones: phoneZones },
  { id: "phone-tall", label: "Flow tall phone · 412 × 852", width: 412, height: 852, safeArea: phoneSafeArea, zones: phoneZones },
  { id: "desktop", label: "Flow desktop panel · 603 × 754", width: 603, height: 754, safeArea: desktopSafeArea, zones: desktopZones },
  { id: "desktop-large", label: "Flow large desktop panel · 795 × 994", width: 795, height: 994, safeArea: desktopSafeArea, zones: desktopZones },
  { id: "landscape", label: "Landscape 16:9 · 1280 × 720", width: 1280, height: 720 },
  { id: "square", label: "Square · 720 × 720", width: 720, height: 720 },
];

/**
 * Authoring rules for responsive Flow productions, shared by the AI pipeline
 * and its skills (docs/flow-playback/authoring.md has the measurements).
 */
export const flowAuthoringRules =
  "Read props.viewport ({width, height, aspect, orientation, safeArea, displayScale}); props.width/height are the stage, " +
  "whose size follows the screen (about 852×1710 on phones, 1080×1350 on desktop panels, 1610×906 in 16:9). " +
  "Fill the whole stage with the background (size it by max(width, height)); frame the subject with a camera that " +
  "fits its region inside the safe area (inset by safeArea.top/right/bottom/left, in stage units), never by stretching. " +
  "Keep titles, labels and diagrams inside the safe area, which is measured live: the platform overlays subject and " +
  "filter at the top and the title, Explore, navigation and seekbar at the bottom (on desktop the title, actions and audio). On phones a column of action buttons " +
  "also stands at the right edge just above the bottom inset (about 70 CSS px wide and 230 CSS px tall, i.e. " +
  "70 / displayScale stage units), and subtitles occupy about 64 CSS px directly above the bottom inset: keep essential " +
  "marks out of both. While paused, phones draw an audio control and a 64 CSS px play button at the centre. " +
  "If code cannot read the safe area, keep essentials inside 840×800 stage units centred 100 units above the stage " +
  "centre, which is clear on every supported screen. " +
  "Size text from the camera scale with a floor of 12 CSS px (12 / displayScale stage units). Recompose for orientation " +
  "where it helps (stack side-by-side diagrams on tall stages). Without props.viewport (older players), draw the " +
  "reference canvas with no insets.";
