import type { Production } from "../../production";
import { extractShaderPrograms } from "../visual/shader-warmup";

/**
 * Rough expansion estimate for Direct3D (ANGLE) compilation: constant loops
 * are unrolled and functions inlined, so compile time follows the expanded
 * code. Counts loops and calls of user functions that themselves loop.
 */
export function estimateShaderExpansion(glsl: string): { loops: number; loopingCalls: number } {
  const loops = glsl.match(/\bfor\s*\(/g)?.length ?? 0;
  const looping = new Set<string>();
  for (const match of glsl.matchAll(/\b(?:float|vec[234]|int|void|mat[234])\s+(\w+)\s*\([^)]*\)\s*\{/g)) {
    const body = glsl.slice(match.index! + match[0].length, glsl.indexOf("}", match.index! + match[0].length) + 1);
    if (/\bfor\s*\(/.test(body)) looping.add(match[1]);
  }
  let loopingCalls = 0;
  for (const name of looping) loopingCalls += Math.max(0, (glsl.match(new RegExp("\\b" + name + "\\s*\\(", "g"))?.length ?? 0) - 1);
  return { loops, loopingCalls };
}

const checks = [
  {
    pattern: /\b(?:linkProgram|ShaderMaterial|RawShaderMaterial)\b/,
    advice: "Measure the opening draw and each new shader variant. Reuse stable programs or materials and specialize expensive shader branches by scene.",
  },
  {
    pattern: /\b(?:texImage2D|texSubImage2D|texImage3D|createTexture|createBuffer|WebGLRenderTarget)\b/,
    advice: "Check when GPU objects and uploads occur. Reuse textures, buffers and targets across draws and release them at teardown.",
  },
  {
    pattern: /\b(?:readPixels|getBufferSubData|toDataURL|gl\.finish)\s*\(/,
    advice: "Check whether GPU readbacks or synchronous exports run during playback. Move them out of the frame loop where possible.",
  },
  {
    pattern: /\b(?:setRenderTarget|bindFramebuffer|EffectComposer)\b/,
    advice: "Measure render passes and overdraw. Skip zero-weight effects and reuse intermediate results when their inputs are unchanged.",
  },
];

/** Source hints for review. Actual cost depends on which code runs and the device. */
export function reviewVisualSources(production: Production) {
  return production.scenes.flatMap((scene, index) => {
    const sources: string[] = scene.code ? [scene.code.source] : [];
    const layers = [...scene.visuals];
    while (layers.length) {
      const layer = layers.pop()!;
      if (!layer.enabled) continue;
      if (layer.code) sources.push(layer.code.source);
      layers.push(...layer.children);
    }
    const advice = checks.filter(check => sources.some(source => check.pattern.test(source))).map(check => check.advice);
    const expansion = sources.flatMap(source => extractShaderPrograms(source)).map(program => estimateShaderExpansion(program.fragment))
      .reduce((worst, next) => next.loopingCalls > worst.loopingCalls ? next : worst, { loops: 0, loopingCalls: 0 });
    if (expansion.loopingCalls >= 12)
      advice.push(`A fragment shader calls looping functions ${expansion.loopingCalls} times. Direct3D compilers inline and unroll them, which can take tens of seconds on integrated GPUs. Reuse noise results, reduce octaves or layers, or use WebGL2 uniform-bounded loops, then measure the scene boundary.`);
    return advice.length ? [{ index, name: scene.name, advice }] : [];
  });
}
