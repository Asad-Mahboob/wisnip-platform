// `@wisnip/characters`: the programmable character API available to production and resource code.
//
// Built separately (public/runtime/character-runtime.js) with `three` and `react` resolved from the
// sandbox, and delivered to a sandbox only when a production's code references this module, so
// productions without characters never download or evaluate it.
export { CharacterInstance, createCharacter } from "./instance";
export type { GeometryFactory } from "./programmable";
export type { CharacterOptions, CharacterLighting } from "./instance";
export { CharacterStage, bindStage, frameShot } from "./stage";
export type { CameraKey, CastMember, StageProperties, ShotName, LightingPreset } from "./stage";
export { geometryCacheDiagnostics } from "./shared-geometry";
export { createCharacterDocument, characterCapabilities, resolveCharacterDocument, RENDER_PRESETS, CHARACTER_FORMAT, ANIMATION_FORMAT } from "../../character/definition";
export { samplePerformance, performanceDuration, sampleExpressions } from "../../character/performance";
export { sampleClip, clipInfo, PROCEDURAL_CLIPS } from "../../character/clips";
export { EXPRESSIONS, FACE_CHANNELS, VISEMES, DEFAULT_MOUTH_SHAPES, blinkAt, mixFace, applyMouth } from "../../character/face";
export { estimateVisemes, sampleDialogue, lineTrack } from "../../character/visemes";
export { JOINTS, JOINT_LIMITS, blendPoses, clampPose } from "../../character/joints";
export const version = 1;
