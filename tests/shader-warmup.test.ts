import { describe, expect, it, vi } from "vitest";
import { extractShaderPrograms, shaderWarmer } from "../app/runtime/visual/shader-warmup";

const vertex = "attribute vec2 pos;void main(){gl_Position=vec4(pos,0.,1.);}";
const fragment = "precision highp float;uniform float t;void main(){gl_FragColor=vec4(t);}";

describe("extractShaderPrograms", () => {
  it("pairs literal vertex and fragment shaders of raw WebGL modules", () => {
    const source = `const gl = canvas.getContext("webgl"); const vs = ${JSON.stringify(vertex)}; const fs = \`${fragment}\`;`;
    expect(extractShaderPrograms(source)).toEqual([{ version: 1, vertex, fragment }]);
  });
  it("ignores modules that do not create a WebGL context themselves", () => {
    expect(extractShaderPrograms(`const fs = ${JSON.stringify(fragment)}; new THREE.WebGLRenderer();`)).toEqual([]);
  });
  it("skips interpolated template literals", () => {
    expect(extractShaderPrograms('canvas.getContext("webgl"); const v = `void main(){gl_Position=vec4(${x});}`;')).toEqual([]);
  });
});

it("drops abandoned queued shaders and retains shared foreground demand", async () => {
  let complete = false;
  const linkProgram = vi.fn();
  const gl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, LINK_STATUS: 3,
    getExtension: () => ({ COMPLETION_STATUS_KHR: 4 }),
    createShader: () => ({}), shaderSource: vi.fn(), compileShader: vi.fn(),
    createProgram: () => ({}), attachShader: vi.fn(), linkProgram,
    getProgramParameter: (_program: unknown, parameter: number) => parameter === 3 || complete,
    isContextLost: () => false, deleteProgram: vi.fn(), deleteShader: vi.fn(),
  };
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => gl }) });
  vi.useFakeTimers();
  try {
    const warmer = shaderWarmer();
    const background = new AbortController();
    const foreground = new AbortController();
    const program = { version: 1 as const, vertex, fragment };
    const shared = { ...program, fragment: fragment + " // shared" };
    const abandoned = { ...program, fragment: fragment + " // abandoned" };
    const backgroundOwner = {};
    const foregroundOwner = {};
    const backgroundWork = warmer.prepare([program, abandoned, shared], 2, background.signal, backgroundOwner);
    const foregroundWork = warmer.prepare([shared], -1, foreground.signal, foregroundOwner);
    background.abort();
    await backgroundWork;
    expect(linkProgram).toHaveBeenCalledTimes(1);
    expect(warmer.metrics(foregroundOwner).queued).toBe(1);
    complete = true;
    await vi.advanceTimersByTimeAsync(50);
    await foregroundWork;
    expect(linkProgram).toHaveBeenCalledTimes(2);
    expect(warmer.isReady([shared])).toBe(true);
    expect(warmer.isReady([abandoned])).toBe(false);
    expect(warmer.metrics(backgroundOwner).last).toBeNull();
    expect(warmer.metrics(foregroundOwner).last?.ok).toBe(true);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
