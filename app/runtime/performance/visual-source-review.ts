import type { Production } from "../../production";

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
    return advice.length ? [{ index, name: scene.name, advice }] : [];
  });
}
