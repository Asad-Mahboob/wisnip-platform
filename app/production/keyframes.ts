import type { JsonObject, JsonValue } from "../production/types";
export const easings = [
  "linear",
  "ease-in",
  "ease-out",
  "ease-in-out",
  "step",
] as const;
export type Easing = (typeof easings)[number];
export type Keyframe = { frame: number; value: number; easing: Easing };
export function readKeys(p: JsonObject, path: string): Keyframe[] {
  const all = p.keyframes;
  if (!all || typeof all !== "object" || Array.isArray(all)) return [];
  const list = all[path];
  if (!Array.isArray(list)) return [];
  return list
    .flatMap((k) => {
      if (
        !k ||
        typeof k !== "object" ||
        Array.isArray(k) ||
        typeof k.frame !== "number" ||
        !Number.isInteger(k.frame) ||
        k.frame < 0 ||
        typeof k.value !== "number" ||
        !Number.isFinite(k.value)
      )
        return [];
      return [
        {
          frame: k.frame,
          value: k.value,
          easing: easings.includes(k.easing as Easing)
            ? (k.easing as Easing)
            : ("linear" as const),
        },
      ];
    })
    .sort((a, b) => a.frame - b.frame);
}
export function numericPaths(p: JsonObject): string[] {
  return Object.entries(p).flatMap(([k, v]) =>
    k === "keyframes" || k.includes(".")
      ? []
      : typeof v === "number"
        ? [k]
        : v && typeof v === "object" && !Array.isArray(v)
          ? Object.entries(v)
              .filter(([a, n]) => !a.includes(".") && typeof n === "number")
              .map(([a]) => `${k}.${a}`)
          : [],
  );
}
export function readNumber(p: JsonObject, path: string): number {
  const [a, b] = path.split(".");
  const v = p[a];
  const n = b && v && typeof v === "object" && !Array.isArray(v) ? v[b] : v;
  return typeof n === "number" ? n : 0;
}
export function writeKeys(
  p: JsonObject,
  path: string,
  keys: Keyframe[],
): JsonObject {
  const old = p.keyframes;
  return {
    ...p,
    keyframes: {
      ...(old && typeof old === "object" && !Array.isArray(old) ? old : {}),
      [path]: keys.map((k) => ({ ...k })),
    },
  };
}
export function evaluateProperties(p: JsonObject, frame: number): JsonObject {
  if (!p.keyframes) return p;
  const out = { ...p };
  for (const path of numericPaths(p)) {
    const keys = readKeys(p, path);
    if (!keys.length) continue;
    const left = keys.filter((k) => k.frame <= frame).at(-1),
      right = keys.find((k) => k.frame > frame);
    let value = left?.value ?? keys[0].value;
    if (left && right) {
      let t = (frame - left.frame) / (right.frame - left.frame);
      switch (left.easing) {
        case "step":
          t = 0;
          break;
        case "ease-in":
          t = t * t;
          break;
        case "ease-out":
          t = 1 - (1 - t) ** 2;
          break;
        case "ease-in-out":
          t = t * t * (3 - 2 * t);
          break;
      }
      value = left.value + (right.value - left.value) * t;
    }
    const [a, b] = path.split(".");
    if (b) {
      const v = out[a];
      if (v && typeof v === "object" && !Array.isArray(v))
        out[a] = { ...v, [b]: value };
    } else out[a] = value as JsonValue;
  }
  return out;
}
