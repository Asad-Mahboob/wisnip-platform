import { getSceneStartFrame } from "./timing";
import type { Production, ProductionScene } from "../production";

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, item]) => [key, canonical(item)]));
}

export async function sceneFingerprint(production: Production, scene: ProductionScene): Promise<string> {
  const { prerender: _, ...authored } = scene;
  const snapshot = {
    scene: authored,
    sceneStart: getSceneStartFrame(production, production.scenes.findIndex(({ id }) => id === scene.id)),
    settings: production.settings,
    resources: [...production.resources].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  };
  const bytes = new TextEncoder().encode(JSON.stringify(canonical(snapshot)));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
