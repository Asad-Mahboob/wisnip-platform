// Narration analysis and synchronization for existing productions. Pure functions over the
// production document; measured durations (from prepared narration audio) are supplied by the
// caller and always preferred over estimates.
import { createId, type AudioElement, type Production, type ProductionScene } from "../../production";
import { spokenSeconds, subtitleCues, TIMING } from "./timing";

export type ClipStatus = "fits" | "overruns" | "long-tail" | "late-start" | "early-start";
export type NarrationClipReport = {
  sceneId: string; sceneName: string; sceneIndex: number; clipId: string; text: string; words: number;
  startFrame: number; durationInFrames: number; sceneDurationInFrames: number;
  speechSeconds: number; durationSource: "measured" | "estimated"; prepared: boolean;
  tailSeconds: number; status: ClipStatus[]; issues: string[];
};
export type NarrationReport = { fps: number; clips: NarrationClipReport[]; openingSeconds: number | null; issues: string[]; scenesWithoutNarration: string[] };

export type TimingRules = { openingSeconds: number; leadSeconds: number; tailSeconds: number; maxTailSeconds: number };
export const DEFAULT_RULES: TimingRules = { ...TIMING };

const narrationClips = (scene: ProductionScene) => scene.audio.filter((clip) => clip.enabled && clip.category === "narration" && clip.source.type === "narration");
const textOf = (clip: AudioElement) => clip.source.type === "narration" ? clip.source.text : "";
const speedOf = (clip: AudioElement) => typeof clip.properties.speed === "number" ? clip.properties.speed : 1;

/** The end of the last visual layer that ends inside the scene (layers define deliberate visual beats). */
function visualEnd(scene: ProductionScene) {
  let end = 0;
  const walk = (elements: ProductionScene["visuals"]) => { for (const element of elements) {
    if (element.enabled && element.startFrame + element.durationInFrames < scene.durationInFrames) end = Math.max(end, element.startFrame + element.durationInFrames);
    walk(element.children);
  } };
  walk(scene.visuals);
  return end;
}

export function analyzeNarration(production: Production, measured: ReadonlyMap<string, number>, rules: TimingRules = DEFAULT_RULES): NarrationReport {
  const fps = production.settings.fps;
  const clips: NarrationClipReport[] = [];
  const scenesWithoutNarration: string[] = [];
  let firstGlobal: number | null = null;
  let offset = 0;
  production.scenes.forEach((scene, sceneIndex) => {
    const sceneClips = narrationClips(scene);
    if (!sceneClips.length) scenesWithoutNarration.push(scene.name);
    const lastEnd = Math.max(0, ...sceneClips.map((clip) => {
      const speech = measured.get(clip.id) ?? spokenSeconds(textOf(clip), speedOf(clip));
      return clip.startFrame + Math.ceil(speech * fps);
    }));
    for (const clip of sceneClips) {
      const measuredSeconds = measured.get(clip.id);
      const speech = measuredSeconds ?? spokenSeconds(textOf(clip), speedOf(clip));
      const speechFrames = Math.ceil(speech * fps);
      const status: ClipStatus[] = [];
      const issues: string[] = [];
      if (firstGlobal === null) firstGlobal = offset + clip.startFrame;
      if (speechFrames > clip.durationInFrames + 1) { status.push("overruns"); issues.push(`Speech (${speech.toFixed(2)} s) is longer than the clip (${(clip.durationInFrames / fps).toFixed(2)} s).`); }
      if (clip.startFrame + speechFrames > scene.durationInFrames) { if (!status.includes("overruns")) status.push("overruns"); issues.push(`Speech ends ${((clip.startFrame + speechFrames - scene.durationInFrames) / fps).toFixed(2)} s after the scene ends.`); }
      const tail = (scene.durationInFrames - lastEnd) / fps;
      if (clip.startFrame + speechFrames === lastEnd && tail > rules.maxTailSeconds && visualEnd(scene) < scene.durationInFrames - rules.maxTailSeconds * fps) {
        status.push("long-tail"); issues.push(`${tail.toFixed(1)} s of the scene remain after the narration ends.`);
      }
      if (sceneIndex === 0 && clip === sceneClips[0] && Math.abs(clip.startFrame / fps - rules.openingSeconds) > 0.35) {
        status.push(clip.startFrame / fps > rules.openingSeconds ? "late-start" : "early-start");
        issues.push(`The opening narration starts at ${(clip.startFrame / fps).toFixed(2)} s; it should start about ${rules.openingSeconds} s in.`);
      }
      if (!status.length) status.push("fits");
      clips.push({ sceneId: scene.id, sceneName: scene.name, sceneIndex, clipId: clip.id, text: textOf(clip),
        words: textOf(clip).trim().split(/\s+/).filter(Boolean).length, startFrame: clip.startFrame, durationInFrames: clip.durationInFrames,
        sceneDurationInFrames: scene.durationInFrames, speechSeconds: Math.round(speech * 100) / 100,
        durationSource: measuredSeconds !== undefined ? "measured" : "estimated",
        prepared: clip.source.type === "narration" && !!clip.source.preparedResourceRefId, tailSeconds: Math.round(tail * 100) / 100, status, issues });
    }
    offset += scene.durationInFrames;
  });
  const issues = clips.flatMap((clip) => clip.issues.map((issue) => `${clip.sceneIndex + 1}. ${clip.sceneName}: ${issue}`));
  const estimated = clips.filter((clip) => clip.durationSource === "estimated").length;
  if (estimated) issues.push(`${estimated} clip(s) use estimated durations because their narration audio has not been prepared in Studio.`);
  return { fps, clips, openingSeconds: firstGlobal === null ? null : firstGlobal / fps, issues, scenesWithoutNarration };
}

export type SyncOptions = { sceneIds?: string[]; trimTails?: boolean; retimeSubtitles?: boolean; rules?: TimingRules };

/**
 * Fits scene, clip, score and subtitle timing to the narration. Never speeds up speech: scenes are
 * extended when narration overruns and (optionally) trimmed when an idle tail remains. Returns the
 * new production and a precise change list.
 */
export function syncNarration(input: Production, measured: ReadonlyMap<string, number>, options: SyncOptions = {}) {
  const production = structuredClone(input);
  const rules = options.rules ?? DEFAULT_RULES;
  const fps = production.settings.fps;
  const changes: string[] = [];
  let firstClipSeen = false;
  production.scenes.forEach((scene, index) => {
    const clips = narrationClips(scene).sort((a, b) => a.startFrame - b.startFrame);
    const isTarget = !options.sceneIds?.length || options.sceneIds.includes(scene.id);
    if (!clips.length || !isTarget) { if (clips.length) firstClipSeen = true; return; }
    const label = `${index + 1}. ${scene.name}`;
    const before = scene.durationInFrames;
    let narrationEnd = 0;
    for (const clip of clips) {
      const speech = measured.get(clip.id) ?? spokenSeconds(textOf(clip), speedOf(clip));
      const speechFrames = Math.ceil(speech * fps) + 1;
      if (!firstClipSeen && index === 0) {
        const opening = Math.round(rules.openingSeconds * fps);
        if (clip.startFrame !== opening) { changes.push(`${label}: opening narration moved from ${(clip.startFrame / fps).toFixed(2)} s to ${rules.openingSeconds} s.`); clip.startFrame = opening; }
      }
      firstClipSeen = true;
      if (clip.durationInFrames < speechFrames) {
        changes.push(`${label}: narration clip extended from ${(clip.durationInFrames / fps).toFixed(2)} s to ${(speechFrames / fps).toFixed(2)} s (${measured.has(clip.id) ? "measured" : "estimated"} speech ${speech.toFixed(2)} s).`);
        clip.durationInFrames = speechFrames;
      }
      narrationEnd = Math.max(narrationEnd, clip.startFrame + speechFrames);
    }
    const needed = narrationEnd + Math.round(rules.tailSeconds * fps);
    if (scene.durationInFrames < needed) {
      scene.durationInFrames = needed;
      changes.push(`${label}: scene extended from ${(before / fps).toFixed(2)} s to ${(needed / fps).toFixed(2)} s so the narration ends ${rules.tailSeconds} s before the cut.`);
    } else if (options.trimTails !== false && scene.durationInFrames - narrationEnd > rules.maxTailSeconds * fps) {
      const target = Math.max(needed, visualEnd(scene));
      if (target < scene.durationInFrames) {
        scene.durationInFrames = target;
        changes.push(`${label}: idle tail trimmed; scene shortened from ${(before / fps).toFixed(2)} s to ${(target / fps).toFixed(2)} s.`);
      }
    }
    if (scene.durationInFrames !== before) {
      for (const clip of scene.audio) {
        if (clip.category === "score" || clip.category === "soundtrack" || clip.category === "ambience") {
          if (clip.startFrame === 0 && clip.durationInFrames === before) { clip.durationInFrames = scene.durationInFrames; clip.fadeOutFrames = Math.min(clip.fadeOutFrames || fps, scene.durationInFrames); }
        }
        if (clip.startFrame >= scene.durationInFrames) { clip.startFrame = Math.max(0, scene.durationInFrames - 1); clip.durationInFrames = 1; changes.push(`${label}: "${clip.name}" started after the new end and was clamped.`); }
        else if (clip.startFrame + clip.durationInFrames > scene.durationInFrames && clip.category !== "narration")
          clip.durationInFrames = scene.durationInFrames - clip.startFrame;
      }
      const resizeVisuals = (elements: ProductionScene["visuals"]) => { for (const element of elements) {
        if (element.startFrame === 0 && element.durationInFrames === before) element.durationInFrames = scene.durationInFrames;
        resizeVisuals(element.children);
      } };
      resizeVisuals(scene.visuals);
    }
    if (options.retimeSubtitles !== false) {
      const narration = clips.map(textOf).join(" ").replace(/\s+/g, " ").trim();
      const language = clips[0].source.type === "narration" ? clips[0].source.language : "en";
      const track = scene.subtitles.find((candidate) => candidate.language === language) ?? scene.subtitles[0];
      const speechFrames = narrationEnd - clips[0].startFrame;
      if (track) {
        const cues = subtitleCues(narration, scene.durationInFrames, fps, clips[0].startFrame / fps, speechFrames);
        const old = track.cues.map((cue) => `${cue.startFrame}:${cue.durationInFrames}:${cue.text}`).join("|");
        const matches = track.cues.map((cue) => cue.text).join(" ").replace(/\s+/g, " ").trim() === narration;
        if (matches || !track.cues.length) {
          // Keep Library links on cues whose text is unchanged.
          track.cues = cues.map((cue) => {
            const existing = track.cues.find((candidate) => candidate.text === cue.text);
            return { id: existing?.id ?? createId(), ...cue, ...(existing?.libraryReferences ? { libraryReferences: existing.libraryReferences } : {}) };
          });
        } else {
          const from = { start: Math.min(...track.cues.map((cue) => cue.startFrame)), end: Math.max(...track.cues.map((cue) => cue.startFrame + cue.durationInFrames)) };
          const scale = (narrationEnd - clips[0].startFrame) / Math.max(1, from.end - from.start);
          track.cues = track.cues.map((cue) => ({ ...cue, startFrame: Math.round(clips[0].startFrame + (cue.startFrame - from.start) * scale),
            durationInFrames: Math.max(1, Math.round(cue.durationInFrames * scale)) }))
            .filter((cue) => cue.startFrame < scene.durationInFrames)
            .map((cue) => ({ ...cue, durationInFrames: Math.min(cue.durationInFrames, scene.durationInFrames - cue.startFrame) }));
        }
        if (track.cues.map((cue) => `${cue.startFrame}:${cue.durationInFrames}:${cue.text}`).join("|") !== old)
          changes.push(`${label}: ${track.cues.length} subtitle cue(s) retimed to the ${matches || !old ? "narration text" : "new narration span"}.`);
      } else if (narration) {
        scene.subtitles.push({ id: createId(), language, label: language.toUpperCase(), style: {},
          cues: subtitleCues(narration, scene.durationInFrames, fps, clips[0].startFrame / fps, speechFrames).map((cue) => ({ id: createId(), ...cue })) });
        changes.push(`${label}: subtitles created from the narration.`);
      }
    }
  });
  return { production, changes };
}
