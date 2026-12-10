import type { JsonObject } from "../../production/types";
import type { PreparedVisualModels } from "./model-preparation";
import type { VisualQuality } from "../performance/quality-controller";
import type { PresentationTheme } from "./presentation-theme";
export type VisualContext = {
 frame: number; time: number; globalFrame: number; globalTime: number;
 fps: number; width: number; height: number; durationInFrames: number;
 playing: boolean; properties: JsonObject; parameters?: JsonObject;
 quality?: VisualQuality;
};
export type VisualModuleRegistration = { id: string; code: string; imports?: Record<string,string> };
export type CompiledVisual = { id: string; code: string; resourceModuleId?: string; entryPoint?: string; context: VisualContext; children: CompiledVisual[] };
export type RegisteredVisual = { id: string; moduleId: string | null; entryPoint?: string; context: VisualContext; children: RegisteredVisual[] };
/** `scene` identifies the scene whose visuals are rendered; a change of scene is presented atomically. */
export type VisualRenderRequest = { width: number; height: number; visuals: CompiledVisual[]; modules?: VisualModuleRegistration[]; imports?: Record<string,string>; displayScale?: number; scene?: string };
export type VisualFrameRequest = { sequence: number; width: number; height: number; visuals: RegisteredVisual[]; displayScale?: number; scene?: string };
export type VisualRuntimeMessage =
 | { type: "wisnip:register-models"; payload: PreparedVisualModels }
 | { type: "wisnip:register"; modules: VisualModuleRegistration[] }
 | { type: "wisnip:render"; payload: VisualFrameRequest }
 | { type: "wisnip:studio-selection"; id?: string }
 | { type: "wisnip:presentation-theme"; theme: PresentationTheme }
 | { type: "wisnip:dispose" };
export type VisualRuntimeResponse =
 | { type: "wisnip:studio-select"; id: string }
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
