// Static checks for generated visual code before it is stored. Execution only ever happens in the
// opaque-origin sandbox; this catches syntax errors and disallowed imports early so the model can
// correct them without a render round-trip.
import type { CodeModule } from "../../production/types";
import { transpileVisual } from "../../runtime/visual/typescript-transpiler";

export const SANDBOX_MODULES = ["react", "react/jsx-runtime", "react/jsx-dev-runtime", "three", "@wisnip/assets", "@wisnip/authoring", "@wisnip/models"];

/** Contract given to models that write scene code. */
export const SCENE_CODE_CONTRACT = `Scene code contract (Wisnip Visual Runtime):
- One ES module whose default export is a React component. It receives props:
  { frame, time, globalFrame, globalTime, fps, width, height, durationInFrames, playing, properties, parameters, quality }.
- Destructure every prop you use from the component's argument (e.g. \`function Scene({ time, width, height })\`); undeclared names crash the scene.
- Rendering must be a pure function of \`frame\`/\`time\` (deterministic export). Never use Date.now, setInterval, requestAnimationFrame loops,
  Math.random without a seed, or CSS animations; derive every motion from \`time\`.
- Allowed imports only: ${SANDBOX_MODULES.join(", ")}, and resource aliases declared by the production. No network, fetch, workers, eval or DOM globals beyond the component's own elements.
- For 3D: create one THREE.WebGLRenderer in a useLayoutEffect keyed on width/height, append its canvas to a ref'd div sized 100%×100%,
  render the scene inside a second useLayoutEffect that depends on [frame], and dispose geometry, materials and the renderer on cleanup.
- GLSL: float literals only (1.0, 255.0), no hex numbers; three.js objects are built imperatively, never as React elements.
- Procedural environments, shaders (THREE.ShaderMaterial with time uniforms), instanced geometry, particles and post-like effects are encouraged.
- Keep code under 40 KB. Use plain JavaScript or JSX (language "jsx").`;

export type CodeCheck = { ok: true } | { ok: false; errors: string[] };

export function checkSceneCode(module: CodeModule, aliases: string[] = []): CodeCheck {
  if (module.source.length > 120_000) return { ok: false, errors: ["Code exceeds 120 KB."] };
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
