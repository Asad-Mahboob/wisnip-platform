// Static checks for generated visual code before it is stored. Execution only ever happens in the
// opaque-origin sandbox; this catches syntax errors and disallowed imports early so the model can
// correct them without a render round-trip.
import type { CodeModule } from "../../production/types";
import * as THREE_EXPORTS from "three";
import { transpileVisual } from "../../runtime/visual/typescript-transpiler";

export const SANDBOX_MODULES = ["react", "react/jsx-runtime", "react/jsx-dev-runtime", "three", "@wisnip/assets", "@wisnip/authoring", "@wisnip/models", "@wisnip/interaction", "@wisnip/characters"];

/**
 * Minimal contract always given to models that write scene code. The full, versioned guidance
 * (renderer lifecycle, GLSL rules, verified templates) comes from the Agent Skills selected for the task.
 */
export const SCENE_CODE_CONTRACT = `Scene code contract (Wisnip Visual Runtime):
- One ES module whose default export is a React component. Props: { frame, time, globalFrame, globalTime, fps, width, height,
  durationInFrames, playing, properties, parameters, quality, children }. Destructure every prop you use; undeclared names crash the scene.
- Allowed imports only: ${SANDBOX_MODULES.join(", ")}, and resource aliases declared by the production. No three/addons, network, workers or eval.
- @wisnip/characters: programmable anime characters (createCharacter, CharacterStage, samplePerformance…); see the character-animation skill. Loaded on demand only by productions that import it.
- @wisnip/interaction (Interactive Timelines only): const ix = useInteraction(); ix.state, ix.checkpoint, ix.region, ix.canSet(key), ix.set({...}), ix.submit(), ix.playSound(id). Writes are validated by the host.
- Timeline scenes are pure functions of frame/time (deterministic export): no Date.now, performance.now, THREE.Clock, requestAnimationFrame loops or unseeded randomness.
- three.js objects are built imperatively in effects (renderer created once per size, rendered in an effect keyed on the frame, disposed on cleanup); never as React elements.
- Adaptive quality: read \`quality\` (may be undefined: default to full detail). \`quality.detail\` = { essential, primary, decorative }, each 0–1: scale optional
  decoration (particles, bloom-like glow, background motion) by \`quality.detail?.decorative ?? 1\` and skip it at 0; never reduce essential scientific content,
  labels or readability. A layer whose properties include importance: "decorative" is omitted by the runtime when its budget is 0.
- Size is not limited by policy: write the code the idea needs, split reusable parts into resource modules.`;

export type CodeCheck = { ok: true } | { ok: false; errors: string[] };

export const MAX_SCENE_CODE = 400_000;

export function checkSceneCode(module: CodeModule, aliases: string[] = []): CodeCheck {
  if (module.source.length > MAX_SCENE_CODE) return { ok: false, errors: [`Code exceeds ${MAX_SCENE_CODE / 1000} KB; move reusable parts into resource modules.`] };
  const result = transpileVisual(module);
  if (!result.success) return { ok: false, errors: result.errors.slice(0, 10) };
  const allowed = new Set([...SANDBOX_MODULES, ...aliases]);
  const errors: string[] = [];
  for (const match of result.code.matchAll(/\brequire\(\s*(["'`])([^"'`]+)\1\s*\)/g))
    if (!allowed.has(match[2])) errors.push(`Import "${match[2]}" is not available in the sandbox.`);
  if (/\bimport\s*\(/.test(result.code)) errors.push("Dynamic import() is not available in the sandbox.");
  if (!/exports\.default\s*=|exports,\s*"default"/.test(result.code)) errors.push("The module must have a default export (a React component).");
  for (const [pattern, message] of [
    [/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource/, "Network access is not available in the sandbox."],
    [/\beval\s*\(|new\s+Function\s*\(/, "Dynamic code evaluation is not allowed."],
    [/\bDate\.now\s*\(|performance\.now\s*\(/, "Use the time/frame props instead of wall-clock time so exports are deterministic."],
  ] as const) if (pattern.test(module.source)) errors.push(message);
  return errors.length ? { ok: false, errors } : { ok: true };
}

/** Finds the dependency array of the React hook call that encloses `position`, if any. */
function enclosingHookDeps(source: string, position: number): string | null {
  const hook = Math.max(source.lastIndexOf("useLayoutEffect(", position), source.lastIndexOf("useEffect(", position), source.lastIndexOf("useMemo(", position));
  if (hook < 0) return null;
  let depth = 0, inString: string | null = null;
  for (let i = source.indexOf("(", hook); i < source.length; i++) {
    const c = source[i];
    if (inString) { if (c === "\\") i++; else if (c === inString) inString = null; continue; }
    if (c === '"' || c === "'" || c === "`") { inString = c; continue; }
    if (c === "(" || c === "{" || c === "[") depth++;
    else if (c === ")" || c === "}" || c === "]") {
      depth--;
      if (depth === 0) {
        if (i < position) return null; // the hook closed before the position: not enclosing
        const body = source.slice(hook, i);
        const deps = /,\s*\[([^\]]*)\]\s*$/.exec(body);
        return deps ? deps[1] : "";
      }
    }
  }
  return null;
}

/**
 * Mistakes the static sandbox check cannot see but that crash, blank or desynchronize a scene at
 * runtime (found in live runs). `mode` relaxes timeline-only rules for interactive productions.
 */
export function lintSceneRuntime(source: string, mode: "timeline" | "interactive" | "hybrid" = "timeline"): string[] {
  const problems: string[] = [];
  if (/["']@wisnip\/interaction["']/.test(source) && mode !== "hybrid")
    problems.push("@wisnip/interaction exists only in Interactive Timelines (settings.mode \"hybrid\" with an interaction definition): set it up with set_interaction, or keep state local with React state.");
  const shaders = [...source.matchAll(/`([^`]*\b(?:gl_FragColor|gl_Position|void\s+main)\b[^`]*)`/g)].map((m) => m[1]);
  if (shaders.some((glsl) => /\b0x[0-9a-fA-F]+\b/.test(glsl)))
    problems.push("GLSL has no hex literals: write colours as float literals such as vec3(0.0, 1.0, 1.0), or pass a THREE.Color uniform.");
  if (shaders.some((glsl) => /(?<![\w.])\d+\s*[/*]\s*\d*\.\d/.test(glsl)))
    problems.push("GLSL does not mix int and float: write integer constants with a decimal point (255.0, not 255).");
  if (shaders.some((glsl) => /\b(uniform|attribute)\s+\w+\s+(projectionMatrix|modelViewMatrix|modelMatrix|viewMatrix|cameraPosition|position|normal|uv)\b/.test(glsl))
    && !/RawShaderMaterial/.test(source))
    problems.push("ShaderMaterial already declares three.js built-ins (projectionMatrix, modelViewMatrix, position, normal, uv…); remove the redeclaration or use RawShaderMaterial.");
  // Observed live: invented classes such as THREE.PointsBasicMaterial crash the scene. Check against the real r187 exports.
  if (/import\s+\*\s+as\s+THREE\s+from\s+["']three["']/.test(source)) {
    const missing = [...new Set([...source.matchAll(/\bTHREE\.([A-Za-z_]\w*)/g)].map((m) => m[1]))].filter((name) => !(name in THREE_EXPORTS));
    if (missing.length) problems.push(`These do not exist in three.js r187: ${missing.map((n) => "THREE." + n).join(", ")}. ` +
      "Use real classes (e.g. PointsMaterial, MeshBasicMaterial, BufferGeometry); addons are not available.");
    // Methods called on an object constructed in place: `const shape = new THREE.Shape(); shape.close()` (no such method; scenario E).
    const exports = THREE_EXPORTS as unknown as Record<string, unknown>;
    const wrong = new Set<string>();
    for (const [, name, cls] of source.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*new\s+THREE\.([A-Za-z_]\w*)\s*\(/g)) {
      const ctor = exports[cls];
      if (typeof ctor !== "function" || !ctor.prototype) continue;
      const instance = ctor.prototype as Record<string, unknown>;
      // Classes that assign their methods in the constructor (WebGLRenderer) have a bare prototype: not checkable this way.
      if (Object.getPrototypeOf(instance) === Object.prototype && Object.getOwnPropertyNames(instance).length <= 3) continue;
      for (const [, method] of source.matchAll(new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$")}\\.([A-Za-z_$][\\w$]*)\\s*\\(`, "g")))
        if (!(method in instance)) wrong.add(`${name}.${method}() (${name} is a THREE.${cls})`);
    }
    if (wrong.size) problems.push(`These methods do not exist in three.js r187: ${[...wrong].slice(0, 6).join(", ")}. Check the class API (e.g. Shape/Path use closePath(), not close()).`);
  }
  // Observed live (React error #62): HTML-style string styles crash the whole scene.
  const stringStyles = [...source.matchAll(/\sstyle\s*=\s*["']([^"']*)["']/g)];
  if (stringStyles.length)
    problems.push(`JSX style must be an object, not a string: write style={{ opacity: 0.15 }} instead of style="${stringStyles[0][1].slice(0, 40)}" (${stringStyles.length} occurrence(s)). In SVG prefer attributes such as opacity="0.15".`);
  if (/\.add\(\s*</.test(source) || /\.add\(\s*(?:React\.)?createElement\(/.test(source))
    problems.push("THREE.Object3D.add takes three.js objects, never React elements: build meshes with new THREE.Mesh(...).");
  if (/new\s+THREE\.Geometry\s*\(|\.vertices\.push\(|\.faces\.push\(/.test(source))
    problems.push("THREE.Geometry was removed from three.js: use BufferGeometry with setAttribute(\"position\", new THREE.BufferAttribute(...)).");
  for (const match of source.matchAll(/new\s+THREE\.WebGLRenderer\s*\(/g)) {
    const deps = enclosingHookDeps(source, match.index!);
    if (deps !== null && /\b(frame|time|globalFrame|globalTime)\b/.test(deps)) {
      problems.push("The WebGLRenderer is created in an effect that re-runs every frame (its dependencies include frame/time). Create the renderer once in an effect keyed on [width, height] and only render in the per-frame effect.");
      break;
    }
  }
  if (mode === "timeline") {
    if (/new\s+THREE\.Clock\s*\(|\.getDelta\s*\(|\.getElapsedTime\s*\(/.test(source))
      problems.push("THREE.Clock is wall-clock time; timeline scenes must derive motion from the time/frame props so seeking and export are deterministic.");
    if (/\brequestAnimationFrame\s*\(/.test(source))
      problems.push("Timeline scenes must not run requestAnimationFrame loops; render from the frame/time props in a layout effect.");
    if (/\bsetInterval\s*\(|\bsetTimeout\s*\(/.test(source))
      problems.push("Timeline scenes must not use timers; derive every change from the frame/time props.");
  }
  return problems;
}
