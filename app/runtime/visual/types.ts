import type { JsonObject } from "../../production/types";
import type { PreparedVisualModels } from "./model-preparation";
import type { VisualQuality } from "../performance/quality-controller";
import type { PresentationTheme } from "./presentation-theme";
import type { InteractionView } from "../interaction/controller";
import type { VisualViewport } from "./viewport";
export type VisualContext = {
 frame: number; time: number; globalFrame: number; globalTime: number;
 fps: number; width: number; height: number; durationInFrames: number;
 playing: boolean; properties: JsonObject; parameters?: JsonObject;
 quality?: VisualQuality;
 /** Interactive Timeline state at this position (also available through `@wisnip/interaction`). */
 interaction?: InteractionView;
 /**
  * Engine-managed drawing-buffer size for authored canvases (opt-in). Size a
  * raw WebGL or 2D canvas's buffer from it and keep its CSS size; draw with
  * `scale` applied (viewport, resolution uniforms, 2D transform). In fixed
  * quality modes `scale` is the level's render scale (1 at high), so the
  * authored resolution is preserved; in automatic mode it also follows the
  * displayed size and adaptive quality. Set by the sandbox.
  */
 resolution?: { scale: number; width: number; height: number };
 /**
  * The stage this frame is rendered for: its size (equal to `width` /
  * `height`), aspect, orientation, the reference canvas, and the overlay safe
  * area in stage units. Fixed productions always see their authored canvas.
  */
 viewport?: VisualViewport;
};
export type VisualModuleRegistration = { id: string; code: string; imports?: Record<string,string> };
export type CompiledVisual = { id: string; code: string; resourceModuleId?: string; entryPoint?: string; context: VisualContext; children: CompiledVisual[] };
export type RegisteredVisual = { id: string; moduleId: string | null; entryPoint?: string; context: VisualContext; children: RegisteredVisual[] };
/** `scene` identifies the scene whose visuals are rendered; a change of scene is presented atomically. */
export type VisualRenderRequest = { width: number; height: number; visuals: CompiledVisual[]; modules?: VisualModuleRegistration[]; imports?: Record<string,string>; displayScale?: number; scene?: string; adaptive?: boolean };
export type VisualFrameRequest = { sequence: number; width: number; height: number; visuals: RegisteredVisual[]; displayScale?: number; scene?: string;
 /** Automatic quality is in effect (engine-managed resolution may follow display size and load). */
 adaptive?: boolean };
export type VisualRuntimeMessage =
 | { type: "wisnip:register-models"; payload: PreparedVisualModels }
 | { type: "wisnip:register"; modules: VisualModuleRegistration[] }
 | { type: "wisnip:render"; payload: VisualFrameRequest }
 | { type: "wisnip:studio-selection"; id?: string }
 /** Host-side workspace state for resource previews (the reverse of wisnip:resource-authoring). */
 | { type: "wisnip:resource-input"; value: unknown }
 | { type: "wisnip:presentation-theme"; theme: PresentationTheme }
 | { type: "wisnip:activity"; active: boolean }
 | { type: "wisnip:interaction"; view: InteractionView | null }
 | { type: "wisnip:interaction-result"; id: number; ok: boolean; error?: string }
 | { type: "wisnip:dispose" };
export type VisualRuntimeResponse =
 | { type: "wisnip:studio-select"; id: string }
 /** A typed `@wisnip/interaction` request; validated by the host (runtime/interaction/bridge.ts). */
 | { type: "wisnip:interaction-request"; id: number; action: "set" | "submit" | "pause" | "play" | "sound"; values?: Record<string, string | number | boolean>; skip?: boolean; sound?: string }
 | { type: "wisnip:ready" }
 | { type: "wisnip:models-ready"; diagnostics: { models: number; pending: number; instances: number; animations: number } }
 | { type: "wisnip:models-error"; message: string }
 | { type: "wisnip:error"; message: string }
 | { type: "wisnip:rendered"; sequence: number; renderTimeMs: number;
     /** Measured GPU execution time of a recent frame (timer queries), when supported. */
     gpuTimeMs?: number; drawCalls?: number;
     /** Estimate: time from the previous commit to the sandbox's next frame. */
     presentDelayMs?: number;
     /** The frame was committed to an incoming scene that is still hidden behind the outgoing one. */
     handover?: boolean }
 /** The incoming scene produced a presentable frame and replaced the outgoing one. */
 | { type: "wisnip:scene-presented"; scene?: string; waitedMs: number; forced: boolean };
