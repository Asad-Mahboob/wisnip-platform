// Static checks for scene and layer code written over MCP, ported from the
// application's app/ai/tools/scene-code.server.ts so MCP-authored code is held
// to the same bar as Unified AI code before it is saved.
//
//   checkSceneCodeModule  ≈ checkSceneCode  (size, syntax, import allowlist,
//                         default export, forbidden APIs) — esbuild replaces
//                         the app's transpileVisual for the syntax pass.
//   lintSceneRuntime      ≡ lintSceneRuntime (runtime crash patterns, THREE
//                         export verification against the real r187, GLSL,
//                         timeline determinism).
//
// Execution still only ever happens in the app's opaque-origin sandbox; these
// checks catch mistakes early so the AI can correct them without a render
// round-trip.

import { transformSync } from "esbuild";
import * as THREE_EXPORTS from "three";

/** Modules the visual sandbox exposes (identical to the application). */
export const SANDBOX_MODULES = [
  "react",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
  "three",
  "@wisnip/assets",
  "@wisnip/authoring",
  "@wisnip/models",
  "@wisnip/interaction",
  "@wisnip/characters",
];

export const MAX_SCENE_CODE = 400_000;

const ESBUILD_LOADER = { javascript: "js", typescript: "ts", jsx: "jsx", tsx: "tsx" };

/** Syntax check via esbuild (the app uses its own TypeScript transpiler). */
function syntaxErrors(module) {
  const loader = ESBUILD_LOADER[module.language];
  if (!loader) return [`Unsupported code language "${module.language}".`];
  try {
    transformSync(module.source, {
      loader,
      format: "esm",
      target: "es2022",
      jsx: "automatic",
      sourcefile: "scene",
    });
    return [];
  } catch (error) {
    const details = error?.errors;
    if (Array.isArray(details) && details.length)
      return details.slice(0, 10).map((issue) => {
        const where = issue.location ? ` (${issue.location.line}:${issue.location.column})` : "";
        return `${issue.text}${where}`;
      });
    return [String(error?.message ?? error).split("\n")[0]];
  }
}

/**
 * Structural checks for one code module. `aliases` are the production's pinned
 * resource reference ids, which scene code may import. Returns problem strings.
 */
export function checkSceneCodeModule(module, aliases = []) {
  if (!module || typeof module.source !== "string") return ["Code module requires a language and source."];
  if (module.source.length > MAX_SCENE_CODE)
    return [`Code exceeds ${MAX_SCENE_CODE / 1000} KB; move reusable parts into resource modules.`];
  const errors = syntaxErrors(module);
  if (errors.length) return errors.slice(0, 10);
  const source = module.source;
  // The sandbox resolves resources through the production imports map, whose keys are
  // "@wisnip/resource/<alias>" (app/runtime/visual/resource-compiler.ts). Bare aliases are
  // accepted as well to stay a superset of the application's own check.
  const allowed = new Set([...SANDBOX_MODULES, ...aliases, ...aliases.map((alias) => `@wisnip/resource/${alias}`)]);
  // Static import specifiers and require() calls (the app inspects the
  // transpiled output; the same specifiers appear in the source).
  const specifiers = [];
  for (const match of source.matchAll(/\bimport\s+(?:[\w*{},\s]+?|\{[\s\S]*?\})\s*from\s*["'`]([^"'`]+)["'`]/g))
    specifiers.push(match[1]);
  for (const match of source.matchAll(/\bexport\s+(?:[\w*{},\s]+?)\s*from\s*["'`]([^"'`]+)["'`]/g))
    specifiers.push(match[1]);
  for (const match of source.matchAll(/\bimport\s*["'`]([^"'`]+)["'`]/g)) specifiers.push(match[1]);
  for (const match of source.matchAll(/\brequire\(\s*["'`]([^"'`]+)["'`]\s*\)/g)) specifiers.push(match[1]);
  for (const specifier of specifiers)
    if (!allowed.has(specifier)) errors.push(`Import "${specifier}" is not available in the sandbox.`);
  if (/\bimport\s*\(/.test(source)) errors.push("Dynamic import() is not available in the sandbox.");
  if (!/\bexport\s+default\b|\bexport\s*\{[^}]*\bas\s+default\b/.test(source) &&
      !/module\.exports\s*=/.test(source))
    errors.push("The module must have a default export (a React component).");
  for (const [pattern, message] of [
    [/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource/, "Network access is not available in the sandbox."],
    [/\beval\s*\(|new\s+Function\s*\(/, "Dynamic code evaluation is not allowed."],
    [/\bDate\.now\s*\(|performance\.now\s*\(/, "Use the time/frame props instead of wall-clock time so exports are deterministic."],
  ]) if (pattern.test(source)) errors.push(message);
  return errors;
}

/** Finds the dependency array of the React hook call that encloses `position`, if any. */
function enclosingHookDeps(source, position) {
  const hook = Math.max(source.lastIndexOf("useLayoutEffect(", position), source.lastIndexOf("useEffect(", position), source.lastIndexOf("useMemo(", position));
  if (hook < 0) return null;
  let depth = 0, inString = null;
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
 * Mistakes the static check cannot see but that crash, blank or desynchronize
 * a scene at runtime. `mode` relaxes timeline-only rules for interactive
 * productions. Ported from the application (three r187 export verification
 * included).
 */
export function lintSceneRuntime(source, mode = "timeline") {
  const problems = [];
  if (/["']@wisnip\/interaction["']/.test(source) && mode !== "hybrid")
    problems.push("@wisnip/interaction exists only in Interactive Timelines (settings.mode \"hybrid\" with an interaction definition): set it up in the app, or keep state local with React state.");
  const shaders = [...source.matchAll(/`([^`]*\b(?:gl_FragColor|gl_Position|void\s+main)\b[^`]*)`/g)].map((m) => m[1]);
  if (shaders.some((glsl) => /\b0x[0-9a-fA-F]+\b/.test(glsl)))
    problems.push("GLSL has no hex literals: write colours as float literals such as vec3(0.0, 1.0, 1.0), or pass a THREE.Color uniform.");
  if (shaders.some((glsl) => /(?<![\w.])\d+\s*[/*]\s*\d*\.\d/.test(glsl)))
    problems.push("GLSL does not mix int and float: write integer constants with a decimal point (255.0, not 255).");
  if (shaders.some((glsl) => /\b(uniform|attribute)\s+\w+\s+(projectionMatrix|modelViewMatrix|modelMatrix|viewMatrix|cameraPosition|position|normal|uv)\b/.test(glsl))
      && !/RawShaderMaterial/.test(source))
    problems.push("ShaderMaterial already declares three.js built-ins (projectionMatrix, modelViewMatrix, position, normal, uv…); remove the redeclaration or use RawShaderMaterial.");
  // Invented classes such as THREE.PointsBasicMaterial crash the scene: check the real r187 exports.
  if (/import\s+\*\s+as\s+THREE\s+from\s+["']three["']/.test(source)) {
    const missing = [...new Set([...source.matchAll(/\bTHREE\.([A-Za-z_]\w*)/g)].map((m) => m[1]))].filter((name) => !(name in THREE_EXPORTS));
    if (missing.length) problems.push(`These do not exist in three.js r187: ${missing.map((n) => "THREE." + n).join(", ")}. ` +
      "Use real classes (e.g. PointsMaterial, MeshBasicMaterial, BufferGeometry); addons are not available.");
    const exports = THREE_EXPORTS;
    const wrong = new Set();
    for (const [, name, cls] of source.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*new\s+THREE\.([A-Za-z_]\w*)\s*\(/g)) {
      const ctor = exports[cls];
      if (typeof ctor !== "function" || !ctor.prototype) continue;
      const instance = ctor.prototype;
      // Classes that assign their methods in the constructor (WebGLRenderer) have a bare prototype: not checkable.
      if (Object.getPrototypeOf(instance) === Object.prototype && Object.getOwnPropertyNames(instance).length <= 3) continue;
      for (const [, method] of source.matchAll(new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$")}\\.([A-Za-z_$][\\w$]*)\\s*\\(`, "g")))
        if (!(method in instance)) wrong.add(`${name}.${method}() (${name} is a THREE.${cls})`);
    }
    if (wrong.size) problems.push(`These methods do not exist in three.js r187: ${[...wrong].slice(0, 6).join(", ")}. Check the class API (e.g. Shape/Path use closePath(), not close()).`);
  }
  // HTML-style string styles crash the whole scene (React error #62).
  const stringStyles = [...source.matchAll(/\sstyle\s*=\s*["']([^"']*)["']/g)];
  if (stringStyles.length)
    problems.push(`JSX style must be an object, not a string: write style={{ opacity: 0.15 }} instead of style="${stringStyles[0][1].slice(0, 40)}" (${stringStyles.length} occurrence(s)). In SVG prefer attributes such as opacity="0.15".`);
  if (/\.add\(\s*</.test(source) || /\.add\(\s*(?:React\.)?createElement\(/.test(source))
    problems.push("THREE.Object3D.add takes three.js objects, never React elements: build meshes with new THREE.Mesh(...).");
  if (/new\s+THREE\.Geometry\s*\(|\.vertices\.push\(|\.faces\.push\(/.test(source))
    problems.push("THREE.Geometry was removed from three.js: use BufferGeometry with setAttribute(\"position\", new THREE.BufferAttribute(...)).");
  for (const match of source.matchAll(/new\s+THREE\.WebGLRenderer\s*\(/g)) {
    const deps = enclosingHookDeps(source, match.index);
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

/**
 * Full static gate for one code module: structural checks first, runtime lint
 * only if they pass (mirrors the application's codeIssues).
 * Returns an array of problems (empty when clean).
 */
export function lintSceneModule(module, { aliases = [], mode = "timeline" } = {}) {
  const structural = checkSceneCodeModule(module, aliases);
  if (structural.length) return structural;
  return lintSceneRuntime(module.source, mode);
}

/**
 * Lints every scene and layer code module of a production document with
 * attribution (mirrors codeIssues in app/ai/tools/production-tools.server.ts).
 * The optional interaction definition is not linted here; the application
 * validates it when the production is opened.
 */
export function lintProductionCode(production) {
  const aliases = Array.isArray(production?.resources) ? production.resources.map((ref) => ref?.id).filter(Boolean) : [];
  const mode = production?.settings?.mode ?? "timeline";
  const options = { aliases, mode };
  const check = (label, module) => {
    if (!module) return [];
    return lintSceneModule(module, options).map((problem) => `${label}: ${problem}`);
  };
  const layerIssues = (elements, path) => elements.flatMap((element) => [
    ...check(`${path} › layer "${element?.name}" (${element?.id})`, element?.code),
    ...layerIssues(element?.children ?? [], `${path} › "${element?.name}"`),
  ]);
  const scenes = Array.isArray(production?.scenes) ? production.scenes : [];
  return scenes.flatMap((scene, index) => {
    const label = `Scene ${index + 1} "${scene?.name}"`;
    return [...check(label, scene?.code), ...layerIssues(scene?.visuals ?? [], label)];
  });
}