---
name: studio-production-schema
description: "The exact Unified Studio production document (wisnip-production v1): settings and modes, scenes, visual layers, audio clips, subtitle tracks, resource references, keyframes, frames and timing, validation rules and granular editing. Use when creating, reading, validating or editing any production JSON or scene structure."
compatibility: Wisnip production format version 1
metadata:
  version: "1.0.0"
  stages: "chat,assemble,program,narration,correct,library,flow"
  triggers: "production,scene,layer,visual,audio,subtitle,cue,json,schema,frame,duration,keyframe,resource,alias,mode,timeline,interactive,hybrid"
  depends: "wisnip-product-knowledge"
---

# Unified Studio production schema

## Document
```ts
Production = {
  format: "wisnip-production"; version: 1; id: string; title: string; description: string;
  settings: { width: number; height: number; fps: number /* ≤240, usually 30 */; mode: "timeline" | "interactive" | "hybrid" };
  resources: { id /* import alias */: string; resourceId: uuid; revisionId: uuid; parameters: JsonObject }[];
  scenes: Scene[] /* at least one */;
  properties: JsonObject;
}
Scene = {
  id: string; name: string; durationInFrames: int > 0;
  code?: { language: "javascript" | "jsx" | "typescript" | "tsx"; source: string };  // the scene's own component
  visuals: VisualElement[];      // layers, rendered inside the scene component as `children`
  audio: AudioElement[]; subtitles: SubtitleTrack[]; properties: JsonObject;
  prerender?: {...}              // managed by Studio; do not author
}
VisualElement = { id; name; enabled; startFrame: int ≥ 0; durationInFrames: int > 0; code?: CodeModule;
  resourceRefId?: string /* a production resource alias */; properties: JsonObject; children: VisualElement[] }
AudioElement = { id; name; enabled; category: "narration" | "dialogue" | "score" | "soundtrack" | "effect" | "ambience";
  source: { type: "narration"; text; language; voice; preparedResourceRefId?; preparedKey? }
        | { type: "resource"; resourceRefId } | { type: "code"; code: CodeModule /* JSON composition */ };
  startFrame; durationInFrames; offsetInSeconds; volume 0..; pan -1..1; fadeInFrames; fadeOutFrames; loop; properties }
SubtitleTrack = { id; language /* BCP-47 like "en" */; label; style: JsonObject;
  cues: { id; text; startFrame; durationInFrames; libraryReferences?: { entryId: uuid; start; end }[] /* ≤24 */ }[] }
```
All frame numbers are **scene-relative integers**. Seconds = frames / fps. A scene's global start is the sum of the preceding scenes' durations.

## Modes
- `timeline` — cinematic, plays on a clock; Flow Summaries, Journey episodes. Narration/score are normal here.
- `interactive` — self-paced; the player does **not** advance time. The sandbox fits the width and the content's own height decides layout. Library bodies must be `interactive`; Explorations are `interactive` or `hybrid`. Do not add narration, a score or timed subtitles unless the request asks for them.
- `hybrid` — a timed presentation that can also be explored interactively.

## Rendering structure
A scene's `code` default export is a React component receiving the runtime props (see the *threejs-runtime* skill). Each enabled visual element active at the current frame is rendered as a child component with its own `frame`/`time` relative to the element's `startFrame`. Elements with `resourceRefId` render the pinned resource's entry point and receive `parameters` from the reference. Nested `children` render inside their parent component's `children` prop.

## Keyframes
Numeric element properties can animate through `properties.keyframes[path] = [{ frame, value, easing }]` with easing `linear | ease-in | ease-out | ease-in-out | step`. Use for simple layer animation; complex motion belongs in code.

## Audio composition (`source.type: "code"`)
`code.source` is JSON: `{ "notes": [{ "startTime": s, "frequency": Hz 20–8000, "duration": s, "waveform"?: "sine|square|sawtooth|triangle", "volume"?: 0–1, "pan"?: -1–1, "envelope"?: { attack, decay, sustain, release } }], "volume": 0.8 }` (≤10,000 notes). Times are relative to the clip start.

## Validation and editing rules
- Ids are non-empty and unique within their list; frames non-negative integers; durations positive integers.
- Resource aliases (`resources[].id`) are what scene code imports; every alias must reference a revision the editor can read.
- Prefer **granular edits** (one scene, one clip, one cue) over replacing the whole production. Load the current working draft first and edit against its `version`; stale versions are rejected.
- Never change `format`/`version`, and never remove the last scene.
- The working draft is not a revision. Record an AI checkpoint revision after meaningful verified changes; identical content reuses the previous revision.
