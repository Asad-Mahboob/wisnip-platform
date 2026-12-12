export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export type JsonObject = {
  [key: string]: JsonValue;
};

import type { InteractionDefinition } from "./interaction";

/** `hybrid` is presented as "Interactive Timeline" (cinematic playback with programmable viewer interaction). */
export type ProductionMode = "timeline" | "interactive" | "hybrid";

export type ProductionSettings = {
  width: number;
  height: number;
  fps: number;
  mode: ProductionMode;
};

export type CodeModule = {
  language: "javascript" | "typescript" | "jsx" | "tsx";
  source: string;
  /**
   * Server-side transpilation of `source` attached to published documents so
   * public players do not need to download the TypeScript compiler. `hash` is
   * the source digest; a mismatch means the output is stale and is ignored.
   * Never persisted by Studio.
   */
  compiled?: { hash: string; code: string };
};

export type ResourceReference = {
  id: string;
  resourceId: string;
  revisionId: string;
  parameters: JsonObject;
};

export type VisualElement = {
  id: string;
  name: string;

  enabled: boolean;

  startFrame: number;
  durationInFrames: number;

  code?: CodeModule;

  resourceRefId?: string;

  properties: JsonObject;

  children: VisualElement[];
};

export type AudioSource =
  | {
      type: "resource";
      resourceRefId: string;
    }
  | {
      type: "narration";
      text: string;
      language: string;
      voice: string;
      preparedResourceRefId?: string;
      preparedKey?: string;
    }
  | {
      type: "code";
      code: CodeModule;
    };

export type AudioCategory =
  | "narration"
  | "dialogue"
  | "score"
  | "soundtrack"
  | "effect"
  | "ambience";

export type AudioElement = {
  id: string;
  name: string;

  enabled: boolean;

  category: AudioCategory;

  source: AudioSource;

  startFrame: number;
  durationInFrames: number;

  offsetInSeconds: number;

  volume: number;
  pan: number;

  fadeInFrames: number;
  fadeOutFrames: number;

  loop: boolean;

  properties: JsonObject;
};

export type SubtitleCue = {
  id: string;
  text: string;
  libraryReferences?: { entryId: string; start: number; end: number }[];

  startFrame: number;
  durationInFrames: number;
};

export type SubtitleTrack = {
  id: string;
  language: string;
  label: string;
  cues: SubtitleCue[];
  style: JsonObject;
};

export type ScenePrerender = {
  resourceId: string;
  revisionId: string;
  fingerprint: string;
  mode: "coded" | "video";
};

export type ProductionScene = {
  id: string;
  name: string;

  durationInFrames: number;

  code?: CodeModule;

  prerender?: ScenePrerender;

  visuals: VisualElement[];
  audio: AudioElement[];
  subtitles: SubtitleTrack[];

  properties: JsonObject;
};

export type Production = {
  format: "wisnip-production";
  version: 1;

  id: string;
  title: string;
  description: string;

  settings: ProductionSettings;

  resources: ResourceReference[];

  scenes: ProductionScene[];

  properties: JsonObject;

  /** Interactive Timeline definition (only on `hybrid` productions). */
  interaction?: InteractionDefinition;
};
