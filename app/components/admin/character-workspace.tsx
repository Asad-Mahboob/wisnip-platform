import { PreviewResolutionSelect, usePreviewResolution } from "./preview-resolution";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { clipInfo, clipIssues, PROCEDURAL_CLIPS, type AnimationClipData } from "../../character/clips";
import {
  characterCapabilities, CHARACTER_FORMAT, RENDER_PRESETS, resolveCharacterDocument, semanticResourceIssues,
  type CharacterDocument, type RenderPresetName,
} from "../../character/document";
import { EXPRESSIONS, FACE_CHANNELS, type FaceState } from "../../character/face";
import { JOINT_LIMITS, JOINT_PARENT, JOINTS, type Euler, type Joint, type JointMask } from "../../character/joints";
import type { Performance } from "../../character/performance";
import { estimateVisemes } from "../../character/visemes";
import { createProduction } from "../../production";
import type { PreparedResources } from "../../resources";
import type { Resource } from "../../resources/types";
import { ProductionRuntime } from "../../runtime/production-runtime";
import { VisualPreview } from "../../runtime/visual/visual-preview";
import { fetchLibraryRevision, resolveLibraryAsset } from "../../studio/resource-library";

// Character and animation workspace for /admin/resources. The viewport is the real production
// runtime: a sandboxed visual runtime running the compiled character resource and the
// @wisnip/characters extension. Document edits go through the resource editor's apply() (undo,
// validation, revision save); view state (camera, toggles, previewed clip, expression, pose test)
// is sent live with `wisnip:resource-input` and never rebuilds the sandbox.

// Scene used by the viewport: character resources export a bound stage; animation resources are
// previewed on the default character.
const VIEWPORT_SOURCE = `import React from "react";
import * as asset from "@wisnip/resource/preview";
import { CharacterStage, createCharacterDocument } from "@wisnip/characters";
const fallback = createCharacterDocument();
const clips = asset.clip ? { [asset.clip.name]: asset.clip } : {};
export default function CharacterWorkspaceViewport(props) {
  if (asset.Stage) return React.createElement(asset.Stage, Object.assign({}, props, { parameters: props.properties.parameters }));
  return React.createElement(CharacterStage, Object.assign({}, props, { document: fallback, clips: clips }));
}`;

type Diagnostics = {
  quality: string; triangles: number; vertices: number; drawCalls: number; bones: number; materials: number; springChains: number;
  geometryBuildMs: number; renderedTriangles: number; renderedCalls: number; updateMs: number; renderMs: number; programs: number;
  secondaryMode: string;
};
type StageReport = { diagnostics: Diagnostics; clips: string[]; unsupported: { capability: string; reason: string }[]; dialogue: { text: string; source: string } | null };

type Selection = { type: "section"; id: Section } | { type: "joint"; id: Joint } | { type: "expression"; id: string }
  | { type: "clip"; id: string } | { type: "attachment"; id: string };
type Section = "body" | "face" | "hair" | "outfit" | "rendering" | "secondary" | "notes" | "bindings" | "rig";
const SECTIONS: [Section, string][] = [["body", "Body proportions"], ["face", "Face and eyes"], ["hair", "Hair"], ["outfit", "Outfit"],
  ["rendering", "Anime rendering"], ["secondary", "Secondary motion"], ["bindings", "Parameters and bindings"], ["rig", "Rig and capabilities"], ["notes", "Continuity notes"]];

type Field = { path: string; label: string } & ({ kind: "number"; min: number; max: number; step: number } | { kind: "color" }
  | { kind: "enum"; options: readonly string[] } | { kind: "boolean" } | { kind: "vector"; min: number; max: number });
const num = (path: string, label: string, min: number, max: number, step = 0.01): Field => ({ path, label, kind: "number", min, max, step });
const color = (path: string, label: string): Field => ({ path, label, kind: "color" });
// Ranges mirror app/character/document.ts so the inspector cannot produce a document the server rejects.
const FIELDS: Partial<Record<Section, Field[]>> = {
  body: [num("body.height", "Height (m)", 1.1, 2.3), num("body.headScale", "Head scale", 0.7, 1.5), num("body.shoulders", "Shoulders", 0.7, 1.4),
    num("body.chest", "Chest", 0.6, 1.5), num("body.waist", "Waist", 0.7, 1.4), num("body.hips", "Hips", 0.7, 1.4), num("body.limbs", "Limb thickness", 0.7, 1.4),
    num("body.legLength", "Leg length", 0.8, 1.25), num("body.armLength", "Arm length", 0.85, 1.2), color("skin.color", "Skin"), color("skin.shadow", "Skin shadow")],
  face: [{ path: "face.shape", label: "Face shape", kind: "enum", options: ["soft", "sharp", "round"] }, num("face.eyeSize", "Eye size", 0.6, 1.6),
    num("face.eyeSpacing", "Eye spacing", 0.7, 1.3), num("face.eyeHeight", "Eye height", -1, 1), num("face.eyeTilt", "Eye tilt", -1, 1),
    num("face.pupil", "Pupil size", 0.2, 1), num("face.highlight", "Eye highlights", 0, 1), num("face.browThickness", "Brow thickness", 0.4, 2),
    num("face.mouthSize", "Mouth size", 0.5, 1.6), color("face.iris", "Iris"), color("face.irisDark", "Iris shade"), color("face.lash", "Lashes"),
    color("face.brow", "Brows"), color("face.blush", "Blush")],
  hair: [{ path: "hair.style", label: "Style", kind: "enum", options: ["long", "bob", "ponytail", "short"] },
    { path: "hair.bangs", label: "Fringe", kind: "enum", options: ["straight", "split", "side"] }, num("hair.length", "Length", 0.5, 1.6),
    num("hair.volume", "Volume", 0.7, 1.4), color("hair.color", "Colour"), color("hair.shadow", "Shadow"), color("hair.highlight", "Highlight")],
  outfit: [{ path: "outfit.top.style", label: "Top", kind: "enum", options: ["jacket", "blouse", "hoodie"] }, color("outfit.top.color", "Top colour"),
    color("outfit.top.shadow", "Top shadow"), color("outfit.top.accent", "Accent (bow, trim)"),
    { path: "outfit.bottom.style", label: "Bottom", kind: "enum", options: ["skirt", "shorts", "trousers"] }, color("outfit.bottom.color", "Bottom colour"),
    color("outfit.bottom.shadow", "Bottom shadow"), color("outfit.legs.color", "Legwear"), color("outfit.legs.shadow", "Legwear shadow"),
    color("outfit.shoes.color", "Shoes"), color("outfit.shoes.shadow", "Shoe shadow")],
  rendering: [{ path: "rendering.preset", label: "Preset", kind: "enum", options: Object.keys(RENDER_PRESETS) },
    { path: "rendering.bands", label: "Shade bands", kind: "number", min: 2, max: 4, step: 1 }, num("rendering.softness", "Band softness", 0, 0.5),
    num("rendering.shadowStrength", "Shadow strength", 0, 1), num("rendering.rim", "Rim light", 0, 2), color("rendering.rimColor", "Rim colour"),
    num("rendering.outline", "Outline width", 0, 0.02, 0.0005), color("rendering.outlineColor", "Outline colour"), num("rendering.hairShine", "Hair shine", 0, 1),
    { path: "rendering.lightDirection", label: "Key light direction", kind: "vector", min: -1, max: 1 }],
  secondary: [{ path: "secondary.enabled", label: "Enabled", kind: "boolean" }, num("secondary.hairStiffness", "Hair stiffness", 0, 1),
    num("secondary.clothStiffness", "Cloth stiffness", 0, 1), num("secondary.damping", "Damping", 0, 1), num("secondary.gravity", "Gravity", 0, 2),
    { path: "secondary.wind", label: "Wind", kind: "vector", min: -3, max: 3 }],
};

const VIEWS: [string, number][] = [["Front", 0], ["¾", 35], ["Side", 90], ["Back", 180]];
const LIGHTING = ["studio", "soft", "sunset", "night", "dramatic"] as const;
const btn = "rounded border border-border px-2 py-1 text-xs hover:bg-soft disabled:opacity-50";
const active = " bg-soft ring-1 ring-accent";
const input = "w-full rounded border border-border bg-page px-2 py-1 text-xs";

function getPath(target: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => (value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined), target);
}
function setPath(target: Record<string, unknown>, path: string, value: unknown) {
  const keys = path.split(".");
  let node = target;
  for (const key of keys.slice(0, -1)) node = node[key] as Record<string, unknown>;
  node[keys.at(-1)!] = value;
}

/** A slider whose intermediate values stay local; the document changes once per gesture (one undo step). */
function NumberField({ label, value, min, max, step, disabled, onCommit, live }: {
  label: string; value: number; min: number; max: number; step: number; disabled?: boolean; onCommit: (value: number) => void; live?: (value: number) => void;
}) {
  const [pending, setPending] = useState<number | null>(null);
  const shown = pending ?? value;
  const commit = () => { if (pending !== null && pending !== value) { live?.(pending); onCommit(pending); } setPending(null); };
  return (
    <label className="grid grid-cols-[minmax(0,1fr)_4.5rem] items-center gap-x-2 text-xs">
      <span className="col-span-2 text-muted">{label}</span>
      <input type="range" min={min} max={max} step={step} value={shown} disabled={disabled} aria-label={label}
        onChange={(event) => { setPending(Number(event.target.value)); live?.(Number(event.target.value)); }}
        onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
      <input type="number" min={min} max={max} step={step} value={Number(shown.toFixed(4))} disabled={disabled} aria-label={label + " value"}
        className={input} onChange={(event) => setPending(Math.min(max, Math.max(min, Number(event.target.value))))} onBlur={commit}
        onKeyDown={(event) => { if (event.key === "Enter") commit(); }} />
    </label>
  );
}

function Panel({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="space-y-2 border-b border-border p-3">
      <div className="flex items-center justify-between gap-2"><h3 className="text-xs font-semibold uppercase tracking-wide text-muted">{title}</h3>{actions}</div>
      {children}
    </section>
  );
}

/** Pointer- and keyboard-resizable separator between workspace panels. */
function Separator({ label, value, min, max, onChange, invert, vertical }: {
  label: string; value: number; min: number; max: number; onChange: (value: number) => void; invert?: boolean; vertical?: boolean;
}) {
  const drag = useRef<{ start: number; value: number } | null>(null);
  const sign = invert ? -1 : 1;
  return (
    <div role="separator" aria-label={label} aria-orientation={vertical ? "horizontal" : "vertical"} aria-valuenow={value} aria-valuemin={min} aria-valuemax={max}
      tabIndex={0} className={(vertical ? "h-1.5 cursor-row-resize" : "w-1.5 cursor-col-resize") + " shrink-0 rounded bg-border/60 hover:bg-accent focus:bg-accent"}
      onPointerDown={(event) => { drag.current = { start: vertical ? event.clientY : event.clientX, value }; event.currentTarget.setPointerCapture(event.pointerId); }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        const delta = ((vertical ? event.clientY : event.clientX) - drag.current.start) * sign;
        onChange(Math.min(max, Math.max(min, drag.current.value + delta)));
      }}
      onPointerUp={() => { drag.current = null; }}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 40 : 10;
        const keys = vertical ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
        if (event.key === keys[0]) onChange(Math.max(min, Math.min(max, value - step * sign)));
        if (event.key === keys[1]) onChange(Math.max(min, Math.min(max, value + step * sign)));
      }} />
  );
}

export function readReport(message: unknown): StageReport | null {
  if (!message || typeof message !== "object") return null;
  const payload = message as Record<string, unknown>;
  if (payload.action !== "character-diagnostics" || !payload.diagnostics || typeof payload.diagnostics !== "object") return null;
  const raw = payload.diagnostics as Record<string, unknown>;
  const numbers = ["triangles", "vertices", "drawCalls", "bones", "materials", "springChains", "geometryBuildMs",
    "renderedTriangles", "renderedCalls", "updateMs", "renderMs", "programs"] as const;
  if (!numbers.every((key) => Number.isFinite(raw[key]) && Number(raw[key]) >= 0)
    || typeof raw.quality !== "string" || typeof raw.secondaryMode !== "string") return null;
  const diagnostics = { quality: raw.quality.slice(0, 40), secondaryMode: raw.secondaryMode.slice(0, 40) } as Diagnostics;
  for (const key of numbers) diagnostics[key] = raw[key] as number;
  const capabilities = (payload.capabilities ?? {}) as Record<string, unknown>;
  const clips = Array.isArray(capabilities.clips) ? capabilities.clips.slice(0, 100).filter((item): item is string => typeof item === "string").map((item) => item.slice(0, 80)) : [];
  const unsupported = Array.isArray(capabilities.unsupported) ? capabilities.unsupported.slice(0, 60).flatMap((item) =>
    item && typeof item === "object" && typeof (item as { capability?: unknown }).capability === "string"
      ? [{ capability: String((item as { capability: string }).capability).slice(0, 80), reason: typeof item.reason === "string" ? item.reason.slice(0, 200) : "" }] : []) : [];
  const dialogue = payload.dialogue && typeof payload.dialogue === "object" && typeof (payload.dialogue as { text?: unknown }).text === "string"
    ? { text: String((payload.dialogue as { text: string }).text).slice(0, 300), source: typeof (payload.dialogue as { source?: unknown }).source === "string" ? (payload.dialogue as { source: string }).source.slice(0, 40) : "" } : null;
  return { diagnostics, clips, unsupported, dialogue };
}

export function CharacterWorkspace({ resource, revisions, apply, locked }: {
  resource: Resource; revisions: Resource[]; apply: (resource: unknown) => boolean; locked: boolean;
}) {
  const data = resource.source.type === "data" ? resource.source.data as Record<string, unknown> : {};
  const isCharacter = data.format === CHARACTER_FORMAT;
  const animationClip = !isCharacter ? (data.clip as AnimationClipData | undefined) : undefined;
  const resolved = useMemo<CharacterDocument | null>(() => {
    try { return isCharacter ? resolveCharacterDocument(data) : null; } catch { return null; }
  }, [resource]);
  const issues = useMemo(() => semanticResourceIssues(resource), [resource]);

  // ---- View state (live, never saved) ---------------------------------------------------------
  const [selection, setSelection] = useState<Selection>(isCharacter ? { type: "section", id: "body" } : { type: "clip", id: animationClip?.name ?? "" });
  const [yaw, setYaw] = useState(0);
  const [target, setTarget] = useState<"full" | "upper" | "face">("full");
  const [orthographic, setOrthographic] = useState(false);
  const [toggles, setToggles] = useState({ grid: false, skeleton: false, wireframe: false, outlines: true });
  const [quality, setQuality] = useState<"auto" | "low" | "medium" | "high">("auto");
  const [lighting, setLighting] = useState<(typeof LIGHTING)[number]>("studio");
  const [reset, setReset] = useState(0);
  const [clip, setClip] = useState<string>(animationClip?.name ?? "idle");
  const [mask, setMask] = useState<JointMask>("full");
  const [layerIdle, setLayerIdle] = useState(false);
  const [loop, setLoop] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [expression, setExpression] = useState<string>("");
  const [gaze, setGaze] = useState<"" | "camera">("camera");
  const [dialogue, setDialogue] = useState("");
  const [pose, setPose] = useState<Partial<Record<Joint, Euler>>>({});
  const [faceTest, setFaceTest] = useState<FaceState>({});
  const [panels, setPanels] = useState({ left: true, right: true, timeline: true, leftWidth: 220, rightWidth: 300, timelineHeight: 150 });
  const [report, setReport] = useState<StageReport | null>(null);

  // ---- Runtime session (rebuilt only when the resource changes) ------------------------
  const [session, setSession] = useState<{ runtime: ProductionRuntime; resources: PreparedResources } | null>(null);
  const [error, setError] = useState("");
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  // Layout follows the workspace's own width (it shares the page with the code editor in Split mode).
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1200);
  const wide = width >= Math.max(1000, 460 + (panels.left ? panels.leftWidth : 0) + (panels.right ? panels.rightWidth : 0));
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const resolution = usePreviewResolution();
  const playhead = useRef(0);
  const key = JSON.stringify(resource);
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    let runtime: ProductionRuntime | undefined;
    let unsubscribe: (() => void) | undefined;
    // Never expose a disposed session to the timeline during preparation.
    setSession(null);
    setPlaying(false);
    setReport(null);
    setError("");
    const timer = setTimeout(() => {
      void (async () => {
        try {
          // Portrait stage: a standing character fills it at every framing without letterboxing.
          const production = createProduction("Character workspace", { width: 720, height: 900, fps: 30, mode: "timeline" });
          production.resources = [{ id: "preview", resourceId: resource.id, revisionId: resource.revisionId, parameters: {} }];
          production.scenes[0].durationInFrames = 30 * 600;
          // Bound fields preview the live document edits. Pass defaults for extra sculpt controls.
          const defaults = resolved?.geometry ? Object.fromEntries(resource.parameters
            .filter(p => !Object.hasOwn(resolved.bindings, p.name)).map(p => [p.name, p.defaultValue])) : {};
          production.scenes[0].properties = { inspect: {}, parameters: defaults };
          production.scenes[0].code = { language: "jsx", source: VIEWPORT_SOURCE } as never;
          runtime = new ProductionRuntime(production);
          runtime.attachResources({
            provider: async (identity) => [resource, ...revisions].find((item) => item.id === identity.resourceId && item.revisionId === identity.revisionId)
              ?? fetchLibraryRevision(identity.resourceId, identity.revisionId, controller.signal),
          });
          await runtime.prepare();
          if (cancelled) return;
          const resources = runtime.getPreparedResources();
          if (!resources) throw new Error("Resource preparation failed.");
          unsubscribe = runtime.subscribe((snapshot) => { setTime(snapshot.clock.time); setPlaying(snapshot.clock.status === "playing"); });
          if (playhead.current > 0) runtime.seek(playhead.current);
          setSession({ runtime, resources });
        } catch (caught) {
          if (!cancelled) setError(caught instanceof Error ? caught.message : String(caught));
          runtime?.dispose();
        }
      })();
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (runtime && unsubscribe) playhead.current = runtime.getSnapshot().clock.time;
      unsubscribe?.();
      controller.abort();
      runtime?.dispose();
    };
  }, [key]);

  // ---- Preview performance -------------------------------------------------------------------
  const allClips = useMemo(() => {
    const names = new Set([...Object.keys(PROCEDURAL_CLIPS), ...Object.keys(resolved?.clips ?? {}), ...(report?.clips ?? [])]);
    if (animationClip) names.add(animationClip.name);
    return [...names];
  }, [resolved, report?.clips, animationClip]);
  const library = useMemo(() => ({ ...(resolved?.clips ?? {}), ...(animationClip ? { [animationClip.name]: animationClip } : {}) }), [resolved, animationClip]);
  const clipDuration = useMemo(() => { try { return clipInfo(clip, library)?.duration ?? 4; } catch { return 4; } }, [clip, library]);
  const dialogueDuration = dialogue.trim() ? Math.max(1, Math.min(12, dialogue.trim().split(/\s+/).length * 0.32)) : 0;
  const duration = Math.max(clipDuration / speed, dialogueDuration ? dialogueDuration + 0.6 : 0, 0.5);
  const posing = Object.keys(pose).length > 0;
  const performance = useMemo<Performance | null>(() => {
    if (!clip && !expression && !dialogue) return null;
    return {
      base: layerIdle && mask !== "full" ? "idle" : undefined,
      layers: clip ? [{ clip, start: 0, speed, fadeIn: 0, fadeOut: 0, mask, rootMotion: false }] : [],
      expressions: expression ? [{ time: 0, expression }] : [],
      gaze: gaze ? [{ time: 0, target: gaze }] : [],
      dialogue: dialogue.trim() ? [{ start: 0.3, duration: dialogueDuration, text: dialogue.trim().slice(0, 300) }] : [],
    };
  }, [clip, mask, layerIdle, speed, expression, gaze, dialogue, dialogueDuration]);
  const resourceInput = useMemo(() => ({
    lighting,
    performance,
    inspect: { ...(quality === "auto" ? {} : { quality }), yaw, target, orthographic, ...toggles, reset, pose: posing ? pose : null,
      face: Object.keys(faceTest).length ? faceTest : null, gaze: gaze || null },
  }), [lighting, performance, quality, yaw, target, orthographic, toggles, reset, pose, posing, faceTest, gaze]);

  // Timeline: loop or stop at the end of the previewed clip.
  useEffect(() => {
    if (!session || !playing || time < duration) return;
    if (loop) session.runtime.seek(time % duration); else { session.runtime.pause(); session.runtime.seek(duration); }
  }, [session, playing, time, duration, loop]);
  useEffect(() => { if (session && !playing) session.runtime.seek(Math.min(time, duration)); }, [clip]);

  // ---- Document editing (through the resource editor: validation, undo, revisions) -----------
  function edit(mutate: (document: Record<string, unknown>) => void) {
    if (locked) return;
    const next = structuredClone(resource) as Resource & { source: { type: "data"; data: Record<string, unknown> } };
    mutate(next.source.data);
    apply(next);
  }
  const editField = (path: string, value: unknown) => edit((document) => {
    // Missing optional sections are filled from defaults before writing into them.
    if (getPath(document, path.split(".").slice(0, -1).join(".")) === undefined && resolved) {
      const top = path.split(".")[0];
      document[top] = structuredClone((resolved as unknown as Record<string, unknown>)[top]);
    }
    setPath(document, path, value);
    if (path === "rendering.preset") Object.assign(document.rendering as object, RENDER_PRESETS[value as RenderPresetName]);
  });

  function field(definition: Field) {
    const value = getPath(resolved, definition.path);
    if (definition.kind === "number") return <NumberField key={definition.path} label={definition.label} value={Number(value)} min={definition.min}
      max={definition.max} step={definition.step} disabled={locked} onCommit={(next) => editField(definition.path, next)} />;
    if (definition.kind === "color") return (
      <label key={definition.path} className="flex items-center justify-between gap-2 text-xs"><span className="text-muted">{definition.label}</span>
        <input type="color" value={String(value)} disabled={locked} aria-label={definition.label} onChange={(event) => editField(definition.path, event.target.value)} /></label>);
    if (definition.kind === "enum") return (
      <label key={definition.path} className="grid gap-1 text-xs"><span className="text-muted">{definition.label}</span>
        <select className={input} value={String(value)} disabled={locked} onChange={(event) => editField(definition.path, event.target.value)}>
          {definition.options.map((option) => <option key={option}>{option}</option>)}</select></label>);
    if (definition.kind === "boolean") return (
      <label key={definition.path} className="flex items-center gap-2 text-xs"><input type="checkbox" checked={!!value} disabled={locked}
        onChange={(event) => editField(definition.path, event.target.checked)} />{definition.label}</label>);
    const vector = (value as Euler) ?? [0, 0, 0];
    return (
      <fieldset key={definition.path} className="grid gap-1 text-xs"><legend className="text-muted">{definition.label}</legend>
        {(["X", "Y", "Z"] as const).map((axis, index) => <NumberField key={axis} label={axis} value={vector[index]} min={definition.min} max={definition.max}
          step={0.01} disabled={locked} onCommit={(next) => editField(definition.path, vector.map((item, i) => (i === index ? next : item)))} />)}
      </fieldset>);
  }

  // ---- Inspector ----------------------------------------------------------------------------
  function inspector(): ReactNode {
    if (selection.type === "joint") {
      const limits = JOINT_LIMITS[selection.id];
      const current = pose[selection.id] ?? [0, 0, 0];
      const embedded = Object.keys(resolved?.clips ?? {});
      return (
        <Panel title={"Joint · " + selection.id} actions={<button type="button" className={btn} onClick={() => setPose({})} disabled={!posing}>Reset pose</button>}>
          <p className="text-xs text-muted">Pose test (degrees, relative to the bind pose, clamped to joint limits). Composed over the previewed clip; not saved until you key it into a clip.</p>
          {(["X (bend)", "Y (twist)", "Z (side)"] as const).map((axis, index) => (
            <NumberField key={axis} label={axis} value={current[index]} min={limits[0][index]} max={limits[1][index]} step={1}
              onCommit={() => undefined} live={(next) => setPose((value) => ({ ...value, [selection.id]: current.map((item, i) => (i === index ? next : item)) as Euler }))} />
          ))}
          {isCharacter && <div className="grid gap-1">
            <span className="text-xs text-muted">Key the pose test into an embedded clip at {time.toFixed(2)} s</span>
            {embedded.length ? embedded.map((name) => <button type="button" key={name} className={btn} disabled={!posing || locked}
              onClick={() => edit((document) => {
                const clips = (document.clips ??= {}) as Record<string, AnimationClipData>;
                const target = clips[name];
                const at = Math.round(Math.min(target.duration, time % Math.max(target.duration, 0.01)) * 1000) / 1000;
                for (const [joint, euler] of Object.entries(pose) as [Joint, Euler][]) {
                  const keys = (target.tracks[joint] ?? []).filter((key) => Math.abs(key[0] - at) > 1e-3);
                  target.tracks[joint] = [...keys, [at, ...euler] as [number, number, number, number]].sort((a, b) => a[0] - b[0]);
                }
              })}>Key into “{name}”</button>) : <p className="text-xs text-muted">Create an embedded clip (Clips → New clip) to key poses.</p>}
          </div>}
        </Panel>
      );
    }
    if (selection.type === "expression") {
      const custom = resolved?.expressions[selection.id];
      const state = custom ?? EXPRESSIONS[selection.id] ?? {};
      return (
        <Panel title={"Expression · " + selection.id} actions={custom
          ? <button type="button" className={btn} disabled={locked} onClick={() => { edit((document) => { delete (document.expressions as Record<string, unknown>)[selection.id]; }); setSelection({ type: "section", id: "face" }); }}>Delete</button>
          : <button type="button" className={btn} disabled={locked || !isCharacter} onClick={() => {
            const name = selection.id + "Custom";
            edit((document) => { (document.expressions ??= {}) as object; (document.expressions as Record<string, FaceState>)[name] = { ...state }; });
            setSelection({ type: "expression", id: name });
          }}>Duplicate as custom</button>}>
          <p className="text-xs text-muted">{custom ? "Custom expression stored in this character." : "Built-in expression (read-only)."} Previewing it in the viewport.</p>
          {FACE_CHANNELS.filter((channel) => custom || state[channel] !== undefined).map((channel) => (
            <NumberField key={channel} label={channel} value={state[channel] ?? 0} min={channel.startsWith("gaze") ? -1 : 0} max={1} step={0.05} disabled={!custom || locked}
              onCommit={(next) => edit((document) => { (document.expressions as Record<string, FaceState>)[selection.id][channel] = next; })} />
          ))}
        </Panel>
      );
    }
    if (selection.type === "clip") {
      const embedded = resolved?.clips[selection.id] ?? (animationClip?.name === selection.id ? animationClip : undefined);
      const procedural = !embedded && Object.hasOwn(PROCEDURAL_CLIPS, selection.id);
      let info: ReturnType<typeof clipInfo> | null = null;
      try { info = clipInfo(selection.id, library); } catch { info = null; }
      const problems = embedded ? clipIssues(embedded) : [];
      const write = (mutate: (clip: AnimationClipData) => void) => edit((document) => {
        mutate(isCharacter ? (document.clips as Record<string, AnimationClipData>)[selection.id] : document.clip as AnimationClipData);
      });
      return (
        <Panel title={"Clip · " + selection.id} actions={embedded && isCharacter ? <button type="button" className={btn} disabled={locked}
          onClick={() => { edit((document) => { delete (document.clips as Record<string, unknown>)[selection.id]; }); setSelection({ type: "section", id: "body" }); }}>Delete</button> : undefined}>
          <p className="text-xs text-muted">{procedural ? "Procedural clip (code-defined, shared by every character)." : embedded ? (isCharacter ? "Embedded keyframe clip." : "This resource's keyframe clip.") : "Clip from a dependency resource."}</p>
          {info && <p className="text-xs">{info.duration.toFixed(2)} s · {info.loop ? "loops" : "plays once"}</p>}
          {embedded && <>
            <NumberField label="Duration (s)" value={embedded.duration} min={0.05} max={60} step={0.05} disabled={locked} onCommit={(next) => write((clip) => { clip.duration = next; })} />
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={embedded.loop} disabled={locked} onChange={(event) => write((clip) => { clip.loop = event.target.checked; })} />Loop</label>
            <label className="grid gap-1 text-xs"><span className="text-muted">Interpolation</span>
              <select className={input} value={embedded.interpolation ?? "smooth"} disabled={locked} onChange={(event) => write((clip) => { clip.interpolation = event.target.value as AnimationClipData["interpolation"]; })}>
                <option>smooth</option><option>linear</option><option>step</option></select></label>
            <p className="text-xs text-muted">Tracks: {Object.keys(embedded.tracks).join(", ") || "none"}{embedded.face ? " · face: " + Object.keys(embedded.face).join(", ") : ""}</p>
            {problems.length > 0 && <ul className="text-xs text-red-500">{problems.slice(0, 6).map((problem) => <li key={problem}>{problem}</li>)}</ul>}
            <p className="text-xs text-muted">Select a joint in the skeleton, set a pose test and key it at the playhead; edit keys precisely in Code mode (Data document).</p>
          </>}
        </Panel>
      );
    }
    if (selection.type === "attachment") {
      const point = resolved?.attachments[selection.id];
      if (!point) return null;
      return (
        <Panel title={"Attachment · " + selection.id} actions={<button type="button" className={btn} disabled={locked} onClick={() => {
          edit((document) => { delete (document.attachments as Record<string, unknown>)[selection.id]; }); setSelection({ type: "section", id: "body" });
        }}>Delete</button>}>
          <label className="grid gap-1 text-xs"><span className="text-muted">Joint</span>
            <select className={input} value={point.joint} disabled={locked} onChange={(event) => editField(`attachments.${selection.id}.joint`, event.target.value)}>
              {JOINTS.map((joint) => <option key={joint}>{joint}</option>)}</select></label>
          {(["offset", "rotation"] as const).map((part) => <fieldset key={part} className="grid gap-1 text-xs"><legend className="text-muted">{part === "offset" ? "Offset (m)" : "Rotation (°)"}</legend>
            {(["X", "Y", "Z"] as const).map((axis, index) => <NumberField key={axis} label={axis} value={point[part][index]} min={part === "offset" ? -0.5 : -180} max={part === "offset" ? 0.5 : 180}
              step={part === "offset" ? 0.005 : 1} disabled={locked} onCommit={(next) => editField(`attachments.${selection.id}.${part}`, point[part].map((item, i) => (i === index ? next : item)))} />)}
          </fieldset>)}
          <p className="text-xs text-muted">Scene code attaches props with <code>instance.attach(object, "{selection.id}")</code>.</p>
        </Panel>
      );
    }
    const section = selection.id;
    if (!resolved) return <Panel title="Animation">{animationClip ? <p className="text-xs">Previewed on the default Wisnip character. Select the clip in the hierarchy to edit its timing.</p> : null}</Panel>;
    if (section === "notes") return (
      <Panel title="Continuity notes"><textarea className={input + " h-40"} defaultValue={resolved.notes ?? ""} key={key} disabled={locked} maxLength={4000}
        aria-label="Continuity notes" onBlur={(event) => { if (event.target.value !== (resolved.notes ?? "")) editField("notes", event.target.value); }} /></Panel>);
    if (section === "bindings") return (
      <Panel title="Parameters and bindings">
        <p className="text-xs text-muted">A production reference restyles this character through resource parameters; each binding writes a parameter value to a document property of the same type.</p>
        {Object.entries(resolved.bindings).map(([parameter, path]) => {
          const declared = resource.parameters.some((item) => item.name === parameter);
          return <div key={parameter} className="flex items-center justify-between gap-2 text-xs">
            <span><code>{parameter}</code> → <code>{path}</code>{!declared && <span className="text-amber-600"> (no resource parameter)</span>}</span>
            <span className="flex gap-1">
              {!declared && <button type="button" className={btn} disabled={locked} onClick={() => {
                const current = getPath(resolved, path);
                const next = structuredClone(resource);
                next.parameters = [...next.parameters, { name: parameter, label: parameter, description: `Overrides ${path}.`,
                  type: typeof current === "string" && /^#/.test(current) ? "color" : typeof current === "number" ? "number" : "string",
                  defaultValue: current as never, required: false, constraints: {} } as never];
                apply(next);
              }}>Declare</button>}
              <button type="button" className={btn} disabled={locked} onClick={() => edit((document) => { delete (document.bindings as Record<string, unknown>)[parameter]; })}>Remove</button>
            </span></div>;
        })}
        <form className="grid gap-1" onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const name = String(form.get("parameter") ?? "").trim(), path = String(form.get("path") ?? "");
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return;
          edit((document) => { document.bindings = { ...(resolved.bindings), ...(document.bindings as object), [name]: path }; });
          event.currentTarget.reset();
        }}>
          <input name="parameter" className={input} placeholder="Parameter name" aria-label="New binding parameter" disabled={locked} />
          <select name="path" className={input} aria-label="Bound property" disabled={locked}>
            {Object.values(FIELDS).flat().filter((item) => item!.kind === "color" || item!.kind === "number").map((item) => <option key={item!.path} value={item!.path}>{item!.path}</option>)}
          </select>
          <button className={btn} disabled={locked}>Add binding</button>
        </form>
      </Panel>);
    if (section === "rig") {
      const capabilities = characterCapabilities(resolved);
      return (
        <Panel title="Rig and capabilities">
          <p className="text-xs">Rig: <strong>{resolved.rig.source}</strong> · {capabilities.joints.length} semantic joints · IK: {capabilities.ik.join(", ")}</p>
          <p className="text-xs">Face: {capabilities.faceChannels.length} channels (shader-drawn) · visemes {capabilities.visemes.join(" ")} · secondary motion {capabilities.secondaryMotion ? "on" : "off"}</p>
          <p className="text-xs text-muted">Lip sync is driven by authored viseme keys when a dialogue line has them; otherwise visemes are estimated from the text and labelled “estimated” (not phoneme-aligned).</p>
          {[...capabilities.unsupported, ...(report?.unsupported ?? [])].length > 0 && <ul className="text-xs text-amber-600">
            {[...capabilities.unsupported, ...(report?.unsupported ?? [])].slice(0, 20).map((item) => <li key={item.capability}>{item.capability}: {item.reason}</li>)}</ul>}
        </Panel>);
    }
    return (
      <Panel title={SECTIONS.find(([id]) => id === section)![1]}>
        {(FIELDS[section] ?? []).map(field)}
        {section === "face" && <details className="text-xs"><summary className="cursor-pointer">Test face channels (preview only)</summary>
          <div className="mt-2 grid gap-1">{FACE_CHANNELS.map((channel) => <NumberField key={channel} label={channel} value={faceTest[channel] ?? 0}
            min={channel.startsWith("gaze") ? -1 : 0} max={1} step={0.05} onCommit={() => undefined}
            live={(next) => setFaceTest((value) => ({ ...value, [channel]: next }))} />)}
            <button type="button" className={btn} onClick={() => setFaceTest({})}>Clear test channels</button></div></details>}
        {section === "outfit" && <p className="text-xs text-muted">Accessories: {resolved.outfit.accessories.map((item) => item.type).join(", ") || "none"} (edit the list in Code mode).</p>}
      </Panel>
    );
  }

  // ---- Hierarchy ----------------------------------------------------------------------------
  const depth = (joint: Joint): number => { let d = 0; for (let parent = JOINT_PARENT[joint]; parent; parent = JOINT_PARENT[parent]) d++; return d; };
  const item = (selected: boolean) => "block w-full truncate rounded px-2 py-1 text-left text-xs hover:bg-soft" + (selected ? " bg-soft font-medium" : "");
  const isSelected = (type: Selection["type"], id: string) => selection.type === type && selection.id === id;
  const hierarchy = (
    <nav aria-label="Character hierarchy" className="min-h-0 overflow-auto">
      {isCharacter && <Panel title="Document">{SECTIONS.map(([id, label]) => <button type="button" key={id} className={item(isSelected("section", id))} aria-current={isSelected("section", id) || undefined}
        onClick={() => setSelection({ type: "section", id })}>{label}</button>)}</Panel>}
      <Panel title="Clips" actions={isCharacter ? <button type="button" className={btn} disabled={locked} onClick={() => {
        let index = 1; while (resolved?.clips["clip" + index]) index++;
        const name = "clip" + index;
        edit((document) => { document.clips = { ...(document.clips as object), [name]: { name, duration: 2, loop: false, interpolation: "smooth", tracks: {} } }; });
        setSelection({ type: "clip", id: name }); setClip(name);
      }}>New clip</button> : undefined}>
        {allClips.map((name) => <button type="button" key={name} className={item(isSelected("clip", name))} onClick={() => { setSelection({ type: "clip", id: name }); setClip(name); }}>
          {name}{resolved?.clips[name] || animationClip?.name === name ? "" : Object.hasOwn(PROCEDURAL_CLIPS, name) ? " · procedural" : " · dependency"}</button>)}
      </Panel>
      {isCharacter && <Panel title="Expressions" actions={<button type="button" className={btn} disabled={locked} onClick={() => {
        let index = 1; while (resolved?.expressions["expression" + index]) index++;
        const name = "expression" + index;
        edit((document) => { document.expressions = { ...(document.expressions as object), [name]: { smile: 0.5 } }; });
        setSelection({ type: "expression", id: name }); setExpression(name);
      }}>New</button>}>
        {[...Object.keys(resolved?.expressions ?? {}), ...Object.keys(EXPRESSIONS)].map((name) => <button type="button" key={name} className={item(isSelected("expression", name))}
          onClick={() => { setSelection({ type: "expression", id: name }); setExpression(name); }}>{name}{resolved?.expressions[name] ? " · custom" : ""}</button>)}
      </Panel>}
      {isCharacter && <Panel title="Attachments" actions={<button type="button" className={btn} disabled={locked} onClick={() => {
        let index = 1; while (resolved?.attachments["point" + index]) index++;
        const name = "point" + index;
        edit((document) => { document.attachments = { ...(resolved?.attachments ?? {}), ...(document.attachments as object), [name]: { joint: "rightHand", offset: [0, -0.08, 0.02], rotation: [0, 0, 0] } }; });
        setSelection({ type: "attachment", id: name });
      }}>New</button>}>
        {Object.keys(resolved?.attachments ?? {}).map((name) => <button type="button" key={name} className={item(isSelected("attachment", name))} onClick={() => setSelection({ type: "attachment", id: name })}>{name}</button>)}
      </Panel>}
      <Panel title="Skeleton">{JOINTS.map((joint) => <button type="button" key={joint} className={item(isSelected("joint", joint))} style={{ paddingLeft: 8 + depth(joint) * 8 }}
        onClick={() => setSelection({ type: "joint", id: joint })}>{joint}{pose[joint] ? " •" : ""}</button>)}</Panel>
    </nav>
  );

  const diagnostics = report?.diagnostics;
  const toggle = (name: keyof typeof toggles, label: string) => <button type="button" className={btn + (toggles[name] ? active : "")} aria-pressed={toggles[name]}
    onClick={() => setToggles((value) => ({ ...value, [name]: !value[name] }))}>{label}</button>;

  return (
    <div ref={container} className="flex h-full min-h-[34rem] min-w-0 flex-col gap-2 p-2">
      {/* Toolbar */}
      <div role="toolbar" aria-label="Viewport" className="flex shrink-0 flex-wrap items-center gap-1">
        <button type="button" className={btn + (panels.left ? active : "")} aria-pressed={panels.left} onClick={() => setPanels((value) => ({ ...value, left: !value.left }))}>Hierarchy</button>
        {VIEWS.map(([label, angle]) => <button type="button" key={label} className={btn + (yaw === angle ? active : "")} aria-pressed={yaw === angle}
          onClick={() => { setYaw(angle); setReset((value) => value + 1); }}>{label}</button>)}
        <select className={btn} aria-label="Framing" value={target} onChange={(event) => setTarget(event.target.value as typeof target)}>
          <option value="full">Full body</option><option value="upper">Upper body</option><option value="face">Face</option></select>
        <button type="button" className={btn + (orthographic ? active : "")} aria-pressed={orthographic} onClick={() => setOrthographic(!orthographic)}>{orthographic ? "Orthographic" : "Perspective"}</button>
        {toggle("skeleton", "Skeleton")}{toggle("wireframe", "Wireframe")}{toggle("outlines", "Outlines")}{toggle("grid", "Grid")}
        <select className={btn} aria-label="Preview lighting" value={lighting} onChange={(event) => setLighting(event.target.value as typeof lighting)}>
          {LIGHTING.map((name) => <option key={name} value={name}>{name} light</option>)}</select>
        <select className={btn} aria-label="Level of detail" value={quality} onChange={(event) => setQuality(event.target.value as typeof quality)}>
          <option value="auto">LOD: adaptive</option><option value="high">LOD: high</option><option value="medium">LOD: medium</option><option value="low">LOD: low</option></select>
        <PreviewResolutionSelect value={resolution} className={btn} />
        <button type="button" className={btn} onClick={() => setReset((value) => value + 1)}>Reset view</button>
        <button type="button" className={btn} onClick={() => { void viewport.current?.requestFullscreen?.(); }}>Fullscreen</button>
        <button type="button" className={btn + (panels.right ? active : "")} aria-pressed={panels.right} onClick={() => setPanels((value) => ({ ...value, right: !value.right }))}>Inspector</button>
        <button type="button" className={btn + (panels.timeline ? active : "")} aria-pressed={panels.timeline} onClick={() => setPanels((value) => ({ ...value, timeline: !value.timeline }))}>Timeline</button>
      </div>
      {issues.length > 0 && <ul role="alert" className="shrink-0 rounded border border-red-500/40 p-2 text-xs text-red-500">
        {issues.slice(0, 6).map((issue) => <li key={issue.path + issue.message}><code>{issue.path}</code>: {issue.message}</li>)}</ul>}
      <div className={"grid min-h-0 flex-1 gap-2 " + (wide ? "" : "grid-cols-2 overflow-auto")}
        style={wide ? { gridTemplateColumns: [panels.left ? `${panels.leftWidth}px 6px` : "", "minmax(0,1fr)", panels.right ? `6px ${panels.rightWidth}px` : ""].filter(Boolean).join(" ") } : undefined}>
        {panels.left && <aside className={"min-h-0 overflow-auto rounded border border-border " + (wide ? "" : "order-2 max-h-[28rem]" + (width < 600 ? " col-span-2" : ""))}>{hierarchy}</aside>}
        {panels.left && wide && <Separator label="Resize hierarchy" value={panels.leftWidth} min={160} max={420} onChange={(value) => setPanels((current) => ({ ...current, leftWidth: value }))} />}
        <div className={"flex min-w-0 flex-col gap-2 " + (wide ? "min-h-0" : "order-1 col-span-2")}>
          <div ref={viewport} className={"relative min-h-0 overflow-hidden rounded bg-black " + (wide ? "flex-1" : "h-[clamp(20rem,48dvh,32rem)] shrink-0")} aria-label="Character viewport (drag to orbit, shift-drag to pan, wheel to zoom)">
            {session ? <VisualPreview previewResolution={resolution.settings} runtime={session.runtime} resources={session.resources} resolveAssetUrl={resolveLibraryAsset} resourceInput={resourceInput}
              onResourceMessage={(message) => { const next = readReport(message); if (next) setReport(next); }} />
              : <p className="p-4 text-sm text-muted" role="status">{error || "Preparing the character runtime…"}</p>}
            {error && session && <p role="alert" className="absolute inset-x-0 bottom-0 bg-black/70 p-2 text-xs text-red-300">{error}</p>}
          </div>
          {panels.timeline && <>
            <Separator vertical invert label="Resize timeline" value={panels.timelineHeight} min={110} max={360} onChange={(value) => setPanels((current) => ({ ...current, timelineHeight: value }))} />
            <section aria-label="Animation timeline" className="shrink-0 space-y-2 overflow-auto rounded border border-border p-2 text-xs" style={{ minHeight: panels.timelineHeight }}>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={btn} disabled={!session} onClick={() => { if (!session) return; if (playing) session.runtime.pause(); else { if (time >= duration) session.runtime.seek(0); void session.runtime.play({ silent: true }); } }}>{playing ? "Pause" : "Play"}</button>
                <button type="button" className={btn} disabled={!session} onClick={() => session?.runtime.seek(0)}>Start</button>
                <input type="range" className="min-w-40 flex-1" min={0} max={duration} step={1 / 30} value={Math.min(time, duration)} aria-label="Timeline position" disabled={!session}
                  onChange={(event) => session?.runtime.seek(Number(event.target.value))} />
                <output className="w-24 tabular-nums">{Math.min(time, duration).toFixed(2)} / {duration.toFixed(2)} s</output>
                <label className="flex items-center gap-1"><input type="checkbox" checked={loop} onChange={(event) => setLoop(event.target.checked)} />Loop</label>
                <select className={btn} aria-label="Playback speed" value={speed} onChange={(event) => setSpeed(Number(event.target.value))}>
                  {[0.25, 0.5, 1, 1.5, 2].map((value) => <option key={value} value={value}>{value}×</option>)}</select>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1">Clip<select className={btn} value={clip} onChange={(event) => setClip(event.target.value)}>
                  <option value="">(none: bind pose)</option>{allClips.map((name) => <option key={name}>{name}</option>)}</select></label>
                <label className="flex items-center gap-1">Mask<select className={btn} value={mask} onChange={(event) => setMask(event.target.value as JointMask)}>
                  {["full", "upper", "lower", "head", "arms", "legs"].map((name) => <option key={name}>{name}</option>)}</select></label>
                <label className="flex items-center gap-1"><input type="checkbox" checked={layerIdle} disabled={mask === "full"} onChange={(event) => setLayerIdle(event.target.checked)} />Over idle</label>
                <label className="flex items-center gap-1">Expression<select className={btn} value={expression} onChange={(event) => setExpression(event.target.value)}>
                  <option value="">(none)</option>{[...Object.keys(resolved?.expressions ?? {}), ...Object.keys(EXPRESSIONS)].map((name) => <option key={name}>{name}</option>)}</select></label>
                <label className="flex items-center gap-1">Gaze<select className={btn} value={gaze} onChange={(event) => setGaze(event.target.value as typeof gaze)}>
                  <option value="camera">camera</option><option value="">forward</option></select></label>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input className={input + " min-w-48 flex-1"} placeholder="Dialogue test line (lip sync preview)" aria-label="Dialogue test line" value={dialogue} maxLength={300}
                  onChange={(event) => setDialogue(event.target.value)} />
                <span className="text-muted">{dialogue.trim() ? `Estimated visemes (${estimateVisemes(dialogue.trim(), dialogueDuration).keys.length} keys) from text — not phoneme-aligned` : "No dialogue"}</span>
              </div>
            </section>
          </>}
        </div>
        {panels.right && wide && <Separator invert label="Resize inspector" value={panels.rightWidth} min={240} max={480} onChange={(value) => setPanels((current) => ({ ...current, rightWidth: value }))} />}
        {panels.right && <aside aria-label="Inspector" className={"min-h-0 overflow-auto rounded border border-border " + (wide ? "" : "order-3 max-h-[28rem]" + (panels.left && width >= 600 ? "" : " col-span-2"))}>
          {inspector()}
          <Panel title="Measured in this viewport">
            {diagnostics ? <dl className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-xs tabular-nums">
              <dt className="text-muted">LOD</dt><dd>{diagnostics.quality}</dd>
              <dt className="text-muted">Character triangles</dt><dd>{diagnostics.triangles.toLocaleString()} (+ outline)</dd>
              <dt className="text-muted">Frame triangles</dt><dd>{diagnostics.renderedTriangles.toLocaleString()}</dd>
              <dt className="text-muted">Draw calls</dt><dd>{diagnostics.renderedCalls} (character {diagnostics.drawCalls})</dd>
              <dt className="text-muted">Bones / springs</dt><dd>{diagnostics.bones} / {diagnostics.springChains}</dd>
              <dt className="text-muted">Shader programs</dt><dd>{diagnostics.programs}</dd>
              <dt className="text-muted">Geometry build</dt><dd>{diagnostics.geometryBuildMs} ms</dd>
              <dt className="text-muted">Pose + face update</dt><dd>{diagnostics.updateMs} ms</dd>
              <dt className="text-muted">Render submit</dt><dd>{diagnostics.renderMs} ms</dd>
              <dt className="text-muted">Secondary motion</dt><dd>{diagnostics.secondaryMode}</dd>
            </dl> : <p className="text-xs text-muted">Waiting for the first frame…</p>}
            {report?.dialogue && <p className="text-xs">Speaking: “{report.dialogue.text}” · lip sync {report.dialogue.source}</p>}
          </Panel>
        </aside>}
      </div>
    </div>
  );
}

export default CharacterWorkspace;
