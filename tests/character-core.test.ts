import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PROCEDURAL_CLIPS, clipInfo, clipIssues, sampleClip, type AnimationClipData } from "../app/character/clips";
import {
  applyBindings, characterCapabilities, createCharacterDocument, resolveCharacterDocument, semanticResourceIssues,
  validateAnimationDocument, validateCharacterDocument,
} from "../app/character/document";
import { EXPRESSIONS, blinkAt, mixFace, overlayFace } from "../app/character/face";
import { JOINT_LIMITS, blendPoses, clampPose } from "../app/character/joints";
import { performanceDuration, samplePerformance, type Performance } from "../app/character/performance";
import { estimateVisemes, sampleDialogue } from "../app/character/visemes";
import { validateResource } from "../app/resources";

const read = (path: string) => JSON.parse(readFileSync(new URL("../" + path, import.meta.url), "utf8"));
const mirei = read("content/characters/mirei-hoshikawa.resource.json");
const greeting = read("content/characters/bright-greeting.animation.resource.json");

describe("character documents", () => {
  it("validates the reference character and animation resources", () => {
    expect(validateResource(mirei).success).toBe(true);
    expect(validateResource(greeting).success).toBe(true);
    expect(semanticResourceIssues(mirei)).toEqual([]);
    expect(semanticResourceIssues(greeting)).toEqual([]);
  });

  it("rejects malformed character data with paths", () => {
    const document = createCharacterDocument() as unknown as Record<string, unknown>;
    const broken = { ...document, body: { ...(document.body as object), height: 9 }, skin: { color: "red" } };
    const result = validateCharacterDocument(broken);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.issues.some((issue) => issue.path.startsWith("body.height"))).toBe(true);
      expect(result.issues.some((issue) => issue.path.startsWith("skin"))).toBe(true);
    }
  });

  it("rejects a character format under the wrong resource kind", () => {
    expect(semanticResourceIssues({ ...mirei, kind: "model" })[0].path).toBe("kind");
    expect(semanticResourceIssues({ ...greeting, kind: "character" })[0].path).toBe("kind");
  });

  it("rejects animation tracks for unknown joints and unordered keys", () => {
    const clip = structuredClone(greeting.source.data.clip) as AnimationClipData & { tracks: Record<string, unknown> };
    clip.tracks.tail = [[0, 0, 0, 0]];
    (clip.tracks.spine as number[][]).reverse();
    expect(validateAnimationDocument({ format: "wisnip-animation", version: 1, clip }).success).toBe(false);
    expect(clipIssues(clip).length).toBeGreaterThan(0);
  });

  it("applies typed parameter bindings without mutating the document", () => {
    const data = mirei.source.data;
    const restyled = applyBindings(data, { hairColor: "#c9a36a", eyeColor: "#3c8fd6" });
    expect(restyled.hair.color).toBe("#c9a36a");
    expect(restyled.face.iris).toBe("#3c8fd6");
    expect(data.hair.color).toBe("#2f2a52");
    expect(() => applyBindings(data, { hairColor: "not a colour" })).toThrow(/#rrggbb/);
    // Unbound parameters are ignored rather than written anywhere.
    expect(resolveCharacterDocument(data, { "__proto__": "#ffffff", unknown: 3 }).hair.color).toBe("#2f2a52");
  });

  it("reports capabilities honestly", () => {
    const capabilities = characterCapabilities(resolveCharacterDocument(mirei.source.data));
    expect(capabilities.rig).toBe("procedural");
    expect(capabilities.visemes).toEqual(["aa", "ih", "ou", "ee", "oh", "nn"]);
    expect(capabilities.expressions).toEqual(expect.arrayContaining(["happy", "curious", "proud"]));
    expect(capabilities.clips).toEqual(expect.arrayContaining(["walk", "look-around"]));
    expect(capabilities.secondaryMotion).toBe(true);
    // A model rig without facial morphs must say so instead of silently ignoring face channels.
    const model = resolveCharacterDocument({ ...mirei.source.data, rig: { source: "model", model: "body", boneMap: { hips: "Hips" }, morphMap: {} } });
    const reported = characterCapabilities(model);
    expect(reported.rig).toBe("model");
    expect(reported.unsupported.length).toBeGreaterThan(0);
  });
});

describe("deterministic animation", () => {
  it("samples every procedural clip identically on repeat and out of order", () => {
    for (const name of Object.keys(PROCEDURAL_CLIPS)) {
      const times = [0, 0.37, 1.9, 0.37, 5.2];
      const first = times.map((time) => JSON.stringify(sampleClip(name, time)));
      const second = [...times].reverse().map((time) => JSON.stringify(sampleClip(name, time))).reverse();
      expect(second).toEqual(first);
    }
  });

  it("accumulates looping root motion linearly", () => {
    const info = clipInfo("walk");
    const one = sampleClip("walk", info.duration).root![2];
    const three = sampleClip("walk", info.duration * 3).root![2];
    expect(one).toBeGreaterThan(0.5);
    expect(three).toBeCloseTo(one * 3, 3);
  });

  it("keeps poses within joint limits", () => {
    const pose = clampPose({ joints: { leftLowerLeg: [-90, 0, 0], head: [0, 400, 0] } });
    expect(pose.joints.leftLowerLeg![0]).toBe(JOINT_LIMITS.leftLowerLeg[0][0]);
    expect(pose.joints.head![1]).toBe(JOINT_LIMITS.head[1][1]);
  });

  it("blends masked layers only on their joints", () => {
    const base = { joints: { spine: [10, 0, 0] as [number, number, number], leftUpperLeg: [20, 0, 0] as [number, number, number] } };
    const layer = { joints: { spine: [30, 0, 0] as [number, number, number], leftUpperLeg: [-20, 0, 0] as [number, number, number] } };
    const upper = blendPoses(base, layer, 0.5, new Set(["spine"]));
    expect(upper.joints.spine![0]).toBe(20);
    expect(upper.joints.leftUpperLeg![0]).toBe(20);
    expect(blendPoses(base, layer, 1, undefined, true).joints.spine![0]).toBe(40);
  });

  const performance: Performance = {
    origin: { position: [1, 0, -2], yaw: -18 },
    layers: [{ clip: "walk", start: 0, end: 3, fadeIn: 0.2, fadeOut: 0.4 }, { clip: "wave", start: 3.5, mask: "upper", fadeIn: 0.3 }],
    expressions: [{ time: 0, expression: "neutral" }, { time: 3.5, expression: "happy", blend: 0.5 }],
    gaze: [{ time: 0, target: "forward" }, { time: 3.5, target: "camera", blend: 0.3 }],
    dialogue: [{ start: 3.6, duration: 2, text: "Hello there!" }],
  };

  it("samples performances as pure functions of time (seek, scrub, replay)", () => {
    const times = [0, 1.234, 3.1, 4.4, 2.2, 0, 4.4];
    const results = times.map((time) => JSON.stringify(samplePerformance(performance, time)));
    expect(results[0]).toBe(results[5]);
    expect(results[4]).toBe(JSON.stringify(samplePerformance(performance, 2.2)));
    expect(results[3]).toBe(results[6]);
  });

  it("keeps travelled distance after a walk layer ends and fades smoothly", () => {
    const end = samplePerformance(performance, 3.0).position;
    const later = samplePerformance(performance, 6).position;
    const after = samplePerformance(performance, 3.6).position;
    expect(Math.hypot(later[0] - 1, later[2] + 2)).toBeGreaterThan(1.5);
    expect(after).toEqual(later);
    // Continuous across the fade-out boundary (no jump).
    const a = samplePerformance(performance, 3.399).position, b = samplePerformance(performance, 3.401).position;
    expect(Math.hypot(a[0] - b[0], a[2] - b[2])).toBeLessThan(0.01);
    expect(end[2]).not.toBe(-2);
  });

  it("blends expressions and reports dialogue source", () => {
    const sample = samplePerformance(performance, 4.5);
    expect(sample.face.smile).toBeGreaterThan(0.5);
    expect(sample.dialogue).toEqual({ text: "Hello there!", source: "estimated" });
    expect(performanceDuration(performance)).toBeGreaterThanOrEqual(5.6);
  });

  it("blinks deterministically from a seed", () => {
    const a = Array.from({ length: 200 }, (_, i) => blinkAt(i / 30, 3, 1));
    const b = Array.from({ length: 200 }, (_, i) => blinkAt(i / 30, 3, 1));
    expect(a).toEqual(b);
    expect(Math.max(...a)).toBeGreaterThan(0.9);
    expect(a.filter((value) => value > 0.5).length).toBeLessThan(40);
  });
});

describe("face and lip sync", () => {
  it("overlays only the channels a layer defines", () => {
    const base = { smile: 0.8, mouthOpen: 0.4 };
    expect(overlayFace(base, {}, 1)).toEqual(base);
    expect(overlayFace(base, { smile: 0 }, 0.5)).toEqual({ smile: 0.4, mouthOpen: 0.4 });
    expect(mixFace(base, {}, 1)).toEqual({ smile: 0, mouthOpen: 0 });
    expect(EXPRESSIONS.happy.smile).toBeGreaterThan(0);
  });

  it("labels text-distributed visemes as estimated, never as phoneme-aligned", () => {
    const track = estimateVisemes("Let's find out together!", 2);
    expect(track.source).toBe("estimated");
    expect(track.keys.length).toBeGreaterThan(4);
    expect(track.keys.every((key, index) => index === 0 || key.time >= track.keys[index - 1].time)).toBe(true);
    expect(track.keys.at(-1)!.time).toBeLessThanOrEqual(2);
  });

  it("prefers authored visemes when present", () => {
    const line = { start: 1, duration: 1, text: "Oh", visemes: [{ time: 0, viseme: "oh" as const }, { time: 0.5, viseme: "nn" as const }] };
    const sample = sampleDialogue([line], 1.1);
    expect(sample?.source).toBe("authored");
    expect(sample?.visemes.oh).toBeGreaterThan(0.5);
    expect(sampleDialogue([line], 2.5).line).toBeNull();
  });
});
