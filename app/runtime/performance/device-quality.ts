import type { QualityLevel } from "./quality-controller";
export function detectInitialQuality(): Exclude<QualityLevel, "ultra"> {
  if (typeof navigator === "undefined") return "high";
  const memory = (navigator as Navigator & { deviceMemory?: number })
    .deviceMemory;
  const cores = navigator.hardwareConcurrency;
  if ((typeof memory === "number" && memory <= 2) || (cores > 0 && cores <= 2))
    return "low";
  if ((typeof memory === "number" && memory <= 4) || (cores > 0 && cores <= 4))
    return "medium";
  return "high";
}
