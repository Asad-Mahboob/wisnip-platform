import { PROCEDURAL_CLIPS, type AnimationClipData } from "./clips";
import { EXPRESSIONS, FACE_CHANNELS, VISEMES, type FaceState, type MouthShape, type Viseme } from "./face";
import { JOINTS, type Joint } from "./joints";

// Character and animation document types, defaults and capability reporting. Kept free of
// zod so the sandboxed character runtime can use it without the validation library;
// validation lives in document.ts (authoring, saving and AI tools).
//
// Both documents live inside ordinary versioned resources as `source.type === "data"`
// payloads, identified by `data.format`:
//   kind "character" + { format: "wisnip-character" }  — a complete character definition;
//   kind "animation" + { format: "wisnip-animation" }  — one reusable clip.
// No new tables or resource lifecycle: identities, revisions, dependencies, parameters and
// production references are the existing resource system's.

export const CHARACTER_FORMAT = "wisnip-character";
export const ANIMATION_FORMAT = "wisnip-animation";

type Vec3 = [number, number, number];

export type HairStyle = "long" | "bob" | "ponytail" | "short";
export type BangsStyle = "straight" | "split" | "side";
export type AccessoryType = "ribbon" | "scarf" | "hairclip";

export type CharacterDocument = {
  format: typeof CHARACTER_FORMAT;
  version: 1;
  /** Continuity notes for authors and the AI (personality, palette intent, signature gestures). */
  notes?: string;
  /** Pinned sandbox geometry module on the native skeleton. Chain points are absolute bind positions. */
  geometry?: {
    dependency: string;
    faceChannels?: (typeof FACE_CHANNELS)[number][];
    joints?: Partial<Record<Joint, [number, number, number]>>;
    head?: { center: [number, number, number]; radius: number };
    chains?: { name: string; kind: "hair" | "cloth"; parent: Joint; points: [number, number, number][] }[];
  };
  body: { height: number; headScale: number; shoulders: number; hips: number; waist: number; chest: number;
    limbs: number; legLength: number; armLength: number };
  skin: { color: string; shadow: string };
  face: { shape: "soft" | "sharp" | "round"; eyeSize: number; eyeSpacing: number; eyeHeight: number; eyeTilt: number;
    iris: string; irisDark: string; pupil: number; highlight: number; lash: string; brow: string; browThickness: number;
    mouthSize: number; blush: string };
  hair: { style: HairStyle; bangs: BangsStyle; color: string; shadow: string; highlight: string; length: number; volume: number };
  outfit: {
    top: { style: "jacket" | "blouse" | "hoodie"; color: string; shadow: string; accent: string };
    bottom: { style: "skirt" | "shorts" | "trousers"; color: string; shadow: string };
    legs: { color: string; shadow: string };
    shoes: { color: string; shadow: string };
    accessories: { type: AccessoryType; color: string }[];
  };
  rendering: { preset: RenderPresetName; bands: number; softness: number; shadowStrength: number; rim: number; rimColor: string;
    outline: number; outlineColor: string; hairShine: number; lightDirection: Vec3 };
  secondary: { enabled: boolean; hairStiffness: number; clothStiffness: number; damping: number; gravity: number; wind: Vec3 };
  expressions: Record<string, FaceState>;
  mouthShapes: Partial<Record<Viseme, MouthShape>>;
  clips: Record<string, AnimationClipData>;
  attachments: Record<string, { joint: Joint; offset: Vec3; rotation: Vec3 }>;
  rig: { source: "procedural" } | {
    source: "model";
    /** Dependency alias of a `model` (GLB) resource. */
    model: string;
    boneMap: Partial<Record<Joint, string>>;
    /** Facial channels and visemes realised by morph targets: target name and weight scale. */
    morphMap: Record<string, { target: string; scale: number }[]>;
    scale: number;
  };
  /** Resource parameter name → document path ("hair.color"), so references can restyle a character without editing it. */
  bindings: Record<string, string>;
};

export type AnimationDocument = { format: typeof ANIMATION_FORMAT; version: 1; clip: AnimationClipData };

export const RENDER_PRESETS = {
  soft: { bands: 2, softness: 0.08, shadowStrength: 0.7, rim: 0.55, outline: 0.0035, hairShine: 0.7 },
  crisp: { bands: 2, softness: 0.02, shadowStrength: 1, rim: 0.35, outline: 0.0045, hairShine: 0.85 },
  flat: { bands: 2, softness: 0.04, shadowStrength: 0.45, rim: 0, outline: 0.004, hairShine: 0.4 },
  dramatic: { bands: 3, softness: 0.05, shadowStrength: 1, rim: 1.3, outline: 0.005, hairShine: 1 },
} as const;
export type RenderPresetName = keyof typeof RENDER_PRESETS;

export function createCharacterDocument(): CharacterDocument {
  return {
    format: CHARACTER_FORMAT, version: 1,
    notes: "",
    body: { height: 1.6, headScale: 1, shoulders: 1, hips: 1, waist: 1, chest: 1, limbs: 1, legLength: 1, armLength: 1 },
    skin: { color: "#fde3d3", shadow: "#e9a99a" },
    face: { shape: "soft", eyeSize: 1, eyeSpacing: 1, eyeHeight: 0, eyeTilt: 0, iris: "#3f7fd6", irisDark: "#1d2f6b",
      pupil: 0.5, highlight: 1, lash: "#2a1c22", brow: "#4a2f2a", browThickness: 1, mouthSize: 1, blush: "#ff8a8a" },
    hair: { style: "long", bangs: "split", color: "#3b2a4a", shadow: "#241733", highlight: "#8f78b8", length: 1, volume: 1 },
    outfit: {
      top: { style: "jacket", color: "#f3f1ec", shadow: "#b9b4c9", accent: "#d6455d" },
      bottom: { style: "skirt", color: "#2e3c63", shadow: "#1b2340" },
      legs: { color: "#2b2730", shadow: "#17141a" },
      shoes: { color: "#5a3a2e", shadow: "#33201a" },
      accessories: [{ type: "ribbon", color: "#d6455d" }],
    },
    rendering: { preset: "soft", ...RENDER_PRESETS.soft, rimColor: "#fff4e6", outlineColor: "#2a1f2b", lightDirection: [0.45, 0.8, 0.6] },
    secondary: { enabled: true, hairStiffness: 0.55, clothStiffness: 0.65, damping: 0.5, gravity: 1, wind: [0, 0, 0] },
    expressions: {},
    mouthShapes: {},
    clips: {},
    attachments: {
      rightHand: { joint: "rightHand", offset: [0, -0.07, 0.01], rotation: [0, 0, 0] },
      leftHand: { joint: "leftHand", offset: [0, -0.07, 0.01], rotation: [0, 0, 0] },
      head: { joint: "head", offset: [0, 0.2, 0], rotation: [0, 0, 0] },
      back: { joint: "chest", offset: [0, 0.05, -0.12], rotation: [0, 0, 0] },
    },
    rig: { source: "procedural" },
    bindings: { hairColor: "hair.color", outfitColor: "outfit.top.color", eyeColor: "face.iris" },
  };
}

export type CharacterCapabilities = {
  rig: "procedural" | "model";
  joints: Joint[];
  faceChannels: string[];
  visemes: Viseme[];
  expressions: string[];
  clips: string[];
  attachments: string[];
  ik: string[];
  secondaryMotion: boolean;
  /** Capabilities the contract defines that this character cannot realise, with the reason. */
  unsupported: { capability: string; reason: string }[];
};

/** Static capability report; backends refine it after loading (e.g. missing morph targets in a GLB). */
export function characterCapabilities(document: CharacterDocument): CharacterCapabilities {
  const procedural = document.rig.source === "procedural";
  const unsupported: CharacterCapabilities["unsupported"] = [];
  let joints = [...JOINTS] as Joint[];
  let faceChannels: string[] = [...FACE_CHANNELS];
  let visemes = [...VISEMES] as Viseme[];
  if (document.geometry?.faceChannels) {
    faceChannels = [...new Set(document.geometry.faceChannels)];
    for (const channel of FACE_CHANNELS) if (!faceChannels.includes(channel))
      unsupported.push({ capability: "face:" + channel, reason: "Not implemented by this geometry module." });
    if (!faceChannels.some(name => ["mouthOpen", "mouthWide", "mouthRound"].includes(name))) visemes = [];
  }
  if (document.rig.source === "model") {
    const rig = document.rig;
    unsupported.push({ capability: "runtime:model-rig", reason: "The GLB rig backend is not implemented yet; this report only describes the mapping." });
    joints = JOINTS.filter((joint) => rig.boneMap[joint]);
    for (const joint of JOINTS) if (!rig.boneMap[joint]) unsupported.push({ capability: `joint:${joint}`, reason: "Not mapped to a model bone." });
    faceChannels = FACE_CHANNELS.filter((channel) => channel === "gazeX" || channel === "gazeY" || rig.morphMap[channel]?.length);
    for (const channel of FACE_CHANNELS) if (!faceChannels.includes(channel)) unsupported.push({ capability: `face:${channel}`, reason: "No morph target mapped." });
    visemes = VISEMES.filter((viseme) => rig.morphMap[viseme]?.length);
    const mouth = rig.morphMap.mouthOpen?.length;
    for (const viseme of VISEMES) if (!visemes.includes(viseme) && !mouth)
      unsupported.push({ capability: `viseme:${viseme}`, reason: "No viseme or mouthOpen morph target mapped." });
  }
  const ik = (["leftHand", "rightHand", "leftFoot", "rightFoot", "head"] as const).filter((end) => {
    const chain: Record<string, Joint[]> = { leftHand: ["leftUpperArm", "leftLowerArm", "leftHand"], rightHand: ["rightUpperArm", "rightLowerArm", "rightHand"],
      leftFoot: ["leftUpperLeg", "leftLowerLeg", "leftFoot"], rightFoot: ["rightUpperLeg", "rightLowerLeg", "rightFoot"], head: ["neck", "head"] };
    return chain[end].every((joint) => joints.includes(joint));
  });
  return {
    rig: procedural ? "procedural" : "model", joints, faceChannels, visemes,
    expressions: [...new Set([...Object.keys(EXPRESSIONS), ...Object.keys(document.expressions)])],
    clips: [...Object.keys(PROCEDURAL_CLIPS), ...Object.keys(document.clips)],
    attachments: Object.keys(document.attachments),
    ik, secondaryMotion: document.secondary.enabled && procedural && (!document.geometry || !!document.geometry.chains?.length),
    unsupported: procedural ? unsupported : [...unsupported, ...(document.secondary.enabled ? [{ capability: "secondaryMotion", reason: "Spring chains are generated for procedural rigs only." }] : [])],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function merge(base: unknown, input: unknown): unknown {
  if (!isRecord(base) || !isRecord(input)) return input === undefined ? structuredClone(base) : structuredClone(input);
  const result: Record<string, unknown> = { ...structuredClone(base) };
  for (const [key, value] of Object.entries(input)) result[key] = key in base ? merge(base[key], value) : structuredClone(value);
  return result;
}

/**
 * Runtime resolution without the validation library: fills omitted fields from the defaults
 * (documents saved through Wisnip are already validated), then applies a reference's parameter
 * values through `bindings`. A bound value must have the type of the property it replaces.
 */
/** Ranges of the fields that size generated geometry (the full rules live in document.ts). */
const GEOMETRY_RANGES: [string, number, number][] = [
  ["body.height", 1.1, 2.3], ["body.headScale", 0.7, 1.5], ["body.shoulders", 0.7, 1.4], ["body.hips", 0.7, 1.4],
  ["body.waist", 0.7, 1.4], ["body.chest", 0.6, 1.5], ["body.limbs", 0.7, 1.4], ["body.legLength", 0.8, 1.25],
  ["body.armLength", 0.85, 1.2], ["face.eyeSize", 0.6, 1.6], ["hair.length", 0.5, 1.6], ["hair.volume", 0.7, 1.4],
  ["rendering.outline", 0, 0.02],
];

function checkGeometryRanges(document: CharacterDocument) {
  for (const [path, min, max] of GEOMETRY_RANGES) {
    const value = path.split(".").reduce<unknown>((target, key) => (isRecord(target) ? target[key] : undefined), document);
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max)
      throw new Error(`Character ${path} must be a number from ${min} to ${max}.`);
  }
}

export function resolveCharacterDocument(input: unknown, parameters: Record<string, unknown> = {}): CharacterDocument {
  if (!isRecord(input) || input.format !== CHARACTER_FORMAT) throw new Error("Expected a wisnip-character document.");
  const document = merge(createCharacterDocument(), input) as CharacterDocument;
  // Explicit maps replace the defaults instead of merging into them.
  for (const key of ["expressions", "clips", "attachments", "bindings", "mouthShapes"] as const)
    if (isRecord(input[key])) (document as Record<string, unknown>)[key] = structuredClone(input[key]);
  for (const [parameter, path] of Object.entries(document.bindings)) {
    if (path.split(".")[0] === "geometry") throw new Error("Geometry module bindings cannot be parameterized.");
    if (!Object.hasOwn(parameters, parameter)) continue;
    const keys = path.split(".");
    let target: unknown = document;
    for (const key of keys.slice(0, -1)) target = isRecord(target) ? target[key] : undefined;
    const last = keys[keys.length - 1];
    if (!isRecord(target) || !(last in target)) throw new Error(`Binding "${parameter}" targets an unknown property "${path}".`);
    const value = parameters[parameter];
    const current = target[last];
    if (typeof value !== typeof current || (typeof current === "string" && /^#/.test(current) && !/^#[0-9a-f]{6}$/i.test(String(value))))
      throw new Error(`Parameter "${parameter}" must be a ${typeof current === "string" && current.startsWith("#") ? "#rrggbb colour" : typeof current}.`);
    target[last] = value;
  }
  checkGeometryRanges(document);
  return document;
}
