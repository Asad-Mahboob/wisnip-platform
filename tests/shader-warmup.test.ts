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

// The warmer is a page singleton that keeps its WebGL context, so every test
// shares one stub context and resets its recorded state.
const state = { complete: new Set<object>(), linked: [] as string[] };
function stubContext() {
  state.complete.clear();
  state.linked.length = 0;
  const gl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, LINK_STATUS: 3,
    getExtension: () => ({ COMPLETION_STATUS_KHR: 4 }),
    createShader: () => ({ source: "" }), shaderSource: (shader: { source: string }, source: string) => { shader.source = source; },
    compileShader: vi.fn(), createProgram: () => ({ shaders: [] as { source: string }[] }),
    attachShader: (program: { shaders: { source: string }[] }, shader: { source: string }) => program.shaders.push(shader),
    linkProgram: (program: { shaders: { source: string }[] }) => state.linked.push(program.shaders[1].source),
    getProgramParameter: (program: { shaders: { source: string }[] }, parameter: number) =>
      parameter === 3 || state.complete.has(program) || state.complete.has(program.shaders[1].source as unknown as object),
    isContextLost: () => false, deleteProgram: vi.fn(), deleteShader: vi.fn(),
  };
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => gl }) });
  return state;
}

it("drops abandoned queued shaders and retains shared foreground demand", async () => {
  const state = stubContext();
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
    // Abandoned work never reached the driver; the shared program runs as foreground work.
    expect(state.linked).toEqual([shared.fragment]);
    state.complete.add(shared.fragment as unknown as object);
    await vi.advanceTimersByTimeAsync(50);
    await foregroundWork;
    expect(state.linked).toEqual([shared.fragment]);
    expect(warmer.isReady([shared])).toBe(true);
    expect(warmer.isReady([abandoned])).toBe(false);
    expect(warmer.metrics(backgroundOwner).last).toBeNull();
    expect(warmer.metrics(foregroundOwner).last?.ok).toBe(true);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("runs foreground work alone and upcoming scenes two at a time", async () => {
  const state = stubContext();
  vi.useFakeTimers();
  try {
    const warmer = shaderWarmer();
    const make = (name: string) => ({ version: 1 as const, vertex, fragment: fragment + " // " + name });
    const opening = make("opening"), second = make("second"), third = make("third"), fourth = make("fourth");
    const signal = new AbortController().signal;
    const owner = {};
    const openingWork = warmer.prepare([opening], -1, signal, owner);
    const upcoming = [warmer.prepare([second], 1, signal, owner), warmer.prepare([third], 2, signal, owner), warmer.prepare([fourth], 3, signal, owner)];
    await vi.advanceTimersByTimeAsync(0);
    // Upcoming scenes wait while the visible scene compiles.
    expect(state.linked).toEqual([opening.fragment]);
    state.complete.add(opening.fragment as unknown as object);
    await vi.advanceTimersByTimeAsync(20);
    await openingWork;
    const slots = (navigator.hardwareConcurrency ?? 0) >= 4 ? 2 : 1;
    expect(state.linked).toEqual([opening.fragment, second.fragment, third.fragment].slice(0, 1 + slots));
    for (const program of [second, third, fourth]) state.complete.add(program.fragment as unknown as object);
    await vi.advanceTimersByTimeAsync(500);
    await Promise.all(upcoming);
    expect(state.linked).toEqual([opening, second, third, fourth].map(program => program.fragment));
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
