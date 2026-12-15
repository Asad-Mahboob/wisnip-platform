import type { Production, VisualElement } from "../../production";
import type { ExecutableVisualModule } from "./resource-compiler";

// Sandbox extensions: platform modules that are too large to ship in every sandbox and are only
// needed by some productions. The host detects use from the production's code and compiled
// resource modules, downloads the extension (same origin, immutable hashed URL in production
// builds) and registers it with the sandbox before the first frame. The sandbox evaluates it once
// with a require limited to its own platform modules (three, react), exactly like resource code.

declare const __WISNIP_CHARACTER_RUNTIME_URL__: string;

export const characterRuntimeUrl = typeof __WISNIP_CHARACTER_RUNTIME_URL__ === "string"
  ? __WISNIP_CHARACTER_RUNTIME_URL__
  : "/runtime/character-runtime.js";

export const EXTENSIONS: Record<string, string> = { "@wisnip/characters": characterRuntimeUrl };
export type ExtensionSource = { name: string; code: string };

function referencesIn(source: string | undefined, found: Set<string>) {
  if (!source) return;
  for (const name of Object.keys(EXTENSIONS)) if (source.includes(name)) found.add(name);
}

function visitVisuals(visuals: readonly VisualElement[], found: Set<string>) {
  for (const visual of visuals) {
    referencesIn(visual.code?.source, found);
    referencesIn(visual.code?.compiled?.code, found);
    visitVisuals(visual.children, found);
  }
}

/** Extension module names referenced anywhere in the production or its compiled resource modules. */
export function requiredExtensions(production: Production, modules: readonly ExecutableVisualModule[] = []): string[] {
  const found = new Set<string>();
  for (const scene of production.scenes) {
    referencesIn(scene.code?.source, found);
    referencesIn(scene.code?.compiled?.code, found);
    visitVisuals(scene.visuals, found);
  }
  for (const module of modules) referencesIn(module.code, found);
  return [...found].sort();
}

const downloads = new Map<string, Promise<string>>();

/** Downloads an extension once per page; a failed download is retried by the next caller. */
export function loadExtension(name: string, sources?: Record<string, string>): Promise<ExtensionSource> {
  if (sources && Object.hasOwn(sources, name)) return Promise.resolve({ name, code: sources[name] });
  const url = EXTENSIONS[name];
  if (!url) return Promise.reject(new Error(`Unknown sandbox extension ${name}.`));
  let pending = downloads.get(name);
  if (!pending) {
    pending = fetch(url, { credentials: "same-origin" }).then((response) => {
      if (!response.ok) throw new Error(`Unable to load ${name} (${response.status}).`);
      return response.text();
    });
    pending.catch(() => downloads.delete(name));
    downloads.set(name, pending);
  }
  return pending.then((code) => ({ name, code }));
}
