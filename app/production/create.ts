import type {
  Production,
  ProductionSettings,
  ProductionScene,
  VisualElement,
  AudioElement,
  AudioSource,
} from "./types";

export function createId(): string {
  return crypto.randomUUID();
}

export function createScene(
  name = "Untitled scene",
  durationInFrames = 300,
): ProductionScene {
  return {
    id: createId(),
    name,
    durationInFrames,

    visuals: [],
    audio: [],
    subtitles: [],

    properties: {},
  };
}

export function createProduction(
  title = "Untitled production",
  options: Partial<ProductionSettings> = {},
): Production {
  const settings: ProductionSettings = {
    width: 1920,
    height: 1080,
    fps: 30,
    mode: "timeline",

    ...options,
  };

  return {
    format: "wisnip-production",
    version: 1,

    id: createId(),
    title,
    description: "",

    settings,

    resources: [],

    scenes: [createScene("Scene 1", settings.fps * 10)],

    properties: {},
  };
}

export function createVisual(
  name = "Untitled visual",
  durationInFrames = 300,
): VisualElement {
  return {
    id: createId(),
    name,

    enabled: true,

    startFrame: 0,
    durationInFrames,

    properties: {},
    children: [],
  };
}

export function createAudio(
  source: AudioSource,
  name = "Untitled audio",
  category: AudioElement["category"] = "effect",
  durationInFrames = 300,
): AudioElement {
  return {
    id: createId(),
    name,
    category,
    source,

    enabled: true,

    startFrame: 0,
    durationInFrames,

    offsetInSeconds: 0,

    volume: 1,
    pan: 0,

    fadeInFrames: 0,
    fadeOutFrames: 0,

    loop: false,

    properties: {},
  };
}
