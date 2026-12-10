// Shader warm-up. Scenes that drive WebGL directly compile their programs
// synchronously when they mount (compileShader/linkProgram followed by a
// status query). On ANGLE/Direct3D a large full-screen shader takes tens of
// seconds to compile, during which the sandbox cannot render or acknowledge
// anything. The browser's GPU process keeps compiled programs in a cache
// shared by every context, so compiling the same GLSL earlier, without
// blocking (KHR_parallel_shader_compile), turns the scene's own synchronous
// compile into a cache hit (measured on Intel UHD/D3D11: 19-40 s -> 5-9 ms).
//
// Only exact string literals are warmed: a program assembled at run time
// cannot be predicted and is simply compiled by the scene as before. The
// warmer never executes authored code; it compiles GLSL, which WebGL is
// designed to accept from untrusted pages.

export type ShaderProgram = { version: 1 | 2; vertex: string; fragment: string };

const RAW_CONTEXT = /getContext\s*\(\s*["'`](?:webgl2?|experimental-webgl)["'`]/;

/** Decodes the value of a JavaScript string literal body (without quotes). */
function decodeLiteral(body: string): string | null {
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c !== "\\") { out += c; continue; }
    const n = body[++i];
    if (n === undefined) return null;
    if (n === "n") out += "\n";
    else if (n === "t") out += "\t";
    else if (n === "r") out += "\r";
    else if (n === "b") out += "\b";
    else if (n === "f") out += "\f";
    else if (n === "v") out += "\v";
    else if (n === "0" && !/[0-9]/.test(body[i + 1] ?? "")) out += "\0";
    else if (n === "x") { const h = body.slice(i + 1, i + 3); if (!/^[0-9a-fA-F]{2}$/.test(h)) return null; out += String.fromCharCode(parseInt(h, 16)); i += 2; }
    else if (n === "u") {
      if (body[i + 1] === "{") { const end = body.indexOf("}", i); if (end < 0) return null; out += String.fromCodePoint(parseInt(body.slice(i + 2, end), 16)); i = end; }
      else { const h = body.slice(i + 1, i + 5); if (!/^[0-9a-fA-F]{4}$/.test(h)) return null; out += String.fromCharCode(parseInt(h, 16)); i += 4; }
    } else if (n === "\r" || n === "\n") { if (n === "\r" && body[i + 1] === "\n") i++; }
    else out += n;
  }
  return out;
}

/** String literal values in a module that are complete GLSL shaders. */
function shaderLiterals(source: string): string[] {
  const found: string[] = [];
  const literal = /"((?:[^"\\\n]|\\[\s\S])*)"|'((?:[^'\\\n]|\\[\s\S])*)'|`((?:[^`\\$]|\\[\s\S]|\$(?!\{))*)`/g;
  for (const match of source.matchAll(literal)) {
    const body = match[1] ?? match[2] ?? match[3];
    if (!body || body.length < 24 || !body.includes("main")) continue;
    const value = decodeLiteral(body);
    if (value && /\bvoid\s+main\s*\(/.test(value)) found.push(value);
  }
  return found;
}

const isVertex = (glsl: string) => /\bgl_Position\b/.test(glsl);
const isFragment = (glsl: string) => /\bgl_Frag(?:Color|Data)\b|\bout\s+(?:lowp|mediump|highp)?\s*vec4\b/.test(glsl) && !isVertex(glsl);
const versionOf = (glsl: string): 1 | 2 => /^\s*#version\s+300\s+es/.test(glsl) ? 2 : 1;

/**
 * The programs a module will most likely link: every vertex x fragment
 * pairing of its literal shaders with the same GLSL version (bounded).
 * Only modules that create raw WebGL contexts are considered; three.js
 * materials are compiled by the governed renderer, which already compiles
 * asynchronously.
 */
export function extractShaderPrograms(source: string | undefined, limit = 12): ShaderProgram[] {
  if (!source || !RAW_CONTEXT.test(source)) return [];
  const shaders = shaderLiterals(source);
  const vertices = shaders.filter(isVertex), fragments = shaders.filter(isFragment);
  const programs: ShaderProgram[] = [];
  for (const fragment of fragments) for (const vertex of vertices) {
    const version = versionOf(fragment);
    if (versionOf(vertex) !== version) continue;
    programs.push({ version, vertex, fragment });
    if (programs.length >= limit) return programs;
  }
  return programs;
}

type Entry = { program: ShaderProgram; state: "queued" | "compiling" | "ready" | "failed"; priority: number; waiters: (() => void)[]; compileMs?: number };
export type ShaderWarmupMetrics = { supported: boolean | null; queued: number; compiling: number; ready: number; failed: number; lastCompileMs: number | null; maxCompileMs: number | null };

const keyOf = (p: ShaderProgram) => p.version + "\u0000" + p.vertex + "\u0000" + p.fragment;
const MAX_ENTRIES = 96;

/**
 * Compiles programs one at a time in priority order (lowest first): parallel
 * compiles slow each other down, so a queue gets the next-needed scene ready
 * soonest. Polls completion with timers, so the page is never blocked.
 */
class ShaderWarmer {
  private entries = new Map<string, Entry>();
  private contexts: Partial<Record<1 | 2, { gl: WebGLRenderingContext | WebGL2RenderingContext; ext: { COMPLETION_STATUS_KHR: number } } | null>> = {};
  private running = false;
  private compileTimes: number[] = [];
  /** Recent compilations (diagnostics): when they finished, how long they took, outcome, fragment size. */
  readonly log: { at: number; ms: number; ok: boolean; fragmentBytes: number; priority: number }[] = [];

  private context(version: 1 | 2) {
    if (this.contexts[version] !== undefined) return this.contexts[version];
    let value: { gl: WebGLRenderingContext | WebGL2RenderingContext; ext: { COMPLETION_STATUS_KHR: number } } | null = null;
    try {
      if (typeof document !== "undefined") {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const gl = canvas.getContext(version === 2 ? "webgl2" : "webgl", { antialias: false, depth: false, stencil: false, powerPreference: "default" }) as WebGLRenderingContext | null;
        const ext = gl?.getExtension("KHR_parallel_shader_compile") as { COMPLETION_STATUS_KHR: number } | null;
        // Without parallel compilation, warming would block this page instead of the sandbox.
        if (gl && ext) value = { gl, ext };
        else gl?.getExtension("WEBGL_lose_context")?.loseContext();
      }
    } catch { value = null; }
    this.contexts[version] = value;
    return value;
  }

  supported(): boolean { return !!this.context(1); }

  /** Queues programs; resolves when all are compiled (or cannot be warmed). */
  prepare(programs: ShaderProgram[], priority: number): Promise<void> {
    const pending: Promise<void>[] = [];
    for (const program of programs) {
      const key = keyOf(program);
      let entry = this.entries.get(key);
      if (!entry) {
        if (!this.context(program.version)) continue;
        if (this.entries.size >= MAX_ENTRIES) this.evict();
        entry = { program, state: "queued", priority, waiters: [] };
        this.entries.set(key, entry);
      } else if (entry.state === "queued") entry.priority = Math.min(entry.priority, priority);
      if (entry.state === "ready" || entry.state === "failed") continue;
      const target = entry;
      pending.push(new Promise((resolve) => target.waiters.push(resolve)));
    }
    void this.pump();
    return Promise.all(pending).then(() => undefined);
  }

  /** True when every program is compiled or cannot be warmed here. */
  isReady(programs: ShaderProgram[]): boolean {
    return programs.every((program) => {
      const entry = this.entries.get(keyOf(program));
      return entry ? entry.state === "ready" || entry.state === "failed" : !this.context(program.version);
    });
  }

  /** Re-ranks queued work, e.g. after a seek. */
  reprioritize(rank: (program: ShaderProgram) => number | undefined) {
    for (const entry of this.entries.values()) if (entry.state === "queued") entry.priority = rank(entry.program) ?? entry.priority;
  }

  metrics(): ShaderWarmupMetrics {
    const counts = { queued: 0, compiling: 0, ready: 0, failed: 0 };
    for (const entry of this.entries.values()) counts[entry.state]++;
    const times = this.compileTimes;
    return { supported: this.contexts[1] === undefined ? null : !!this.contexts[1], ...counts,
      lastCompileMs: times.length ? Math.round(times[times.length - 1]) : null, maxCompileMs: times.length ? Math.round(Math.max(...times)) : null };
  }

  private evict() {
    for (const [key, entry] of this.entries) if (entry.state === "ready" || entry.state === "failed") { this.entries.delete(key); if (this.entries.size < MAX_ENTRIES) return; }
  }

  private async pump() {
    if (this.running) return;
    this.running = true;
    try {
      for (;;) {
        let next: Entry | undefined;
        for (const entry of this.entries.values()) if (entry.state === "queued" && (!next || entry.priority < next.priority)) next = entry;
        if (!next) return;
        await this.compile(next);
      }
    } finally { this.running = false; }
  }

  private async compile(entry: Entry) {
    const context = this.context(entry.program.version);
    entry.state = "compiling";
    if (!context) { this.finish(entry, "failed"); return; }
    const { gl, ext } = context;
    const started = performance.now();
    const shaders: WebGLShader[] = [];
    let program: WebGLProgram | null = null;
    try {
      for (const [type, source] of [[gl.VERTEX_SHADER, entry.program.vertex], [gl.FRAGMENT_SHADER, entry.program.fragment]] as const) {
        const shader = gl.createShader(type)!;
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        shaders.push(shader);
      }
      program = gl.createProgram()!;
      for (const shader of shaders) gl.attachShader(program, shader);
      gl.linkProgram(program);
      while (!gl.getProgramParameter(program, ext.COMPLETION_STATUS_KHR)) {
        if (gl.isContextLost()) throw new Error("context lost");
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const ok = !!gl.getProgramParameter(program, gl.LINK_STATUS);
      this.compileTimes.push(performance.now() - started);
      this.log.push({ at: Math.round(performance.now()), ms: Math.round(performance.now() - started), ok, fragmentBytes: entry.program.fragment.length, priority: entry.priority });
      if (this.log.length > 32) this.log.shift();
      if (this.compileTimes.length > 32) this.compileTimes.shift();
      this.finish(entry, ok ? "ready" : "failed");
    } catch (error) {
      this.log.push({ at: Math.round(performance.now()), ms: Math.round(performance.now() - started), ok: false, fragmentBytes: entry.program.fragment.length, priority: entry.priority });
      if (this.log.length > 32) this.log.shift();
      void error;
      this.finish(entry, "failed");
      if (gl.isContextLost()) this.contexts[entry.program.version] = undefined;
    } finally {
      // The GPU process keeps the compiled program in its cache; these objects are not needed.
      if (program) gl.deleteProgram(program);
      for (const shader of shaders) gl.deleteShader(shader);
    }
  }

  private finish(entry: Entry, state: "ready" | "failed") {
    entry.state = state;
    const waiters = entry.waiters.splice(0);
    for (const resolve of waiters) resolve();
  }
}

let warmer: ShaderWarmer | undefined;
/** One warmer per page: the GPU process cache it fills is shared by every context. */
export function shaderWarmer(): ShaderWarmer {
  if (!warmer) {
    warmer = new ShaderWarmer();
    // Development builds expose the warmer to browser benchmarks.
    if (import.meta.env?.DEV && typeof window !== "undefined") (window as unknown as { __wisnipShaderWarmer?: ShaderWarmer }).__wisnipShaderWarmer = warmer;
  }
  return warmer;
}

/** Programs of everything a scene renders: its own code and its layers' code. */
export function sceneShaderPrograms(scene: { code?: { source: string }; visuals: { code?: { source: string }; children: unknown[] }[] }): ShaderProgram[] {
  const programs: ShaderProgram[] = [];
  const visit = (elements: { code?: { source: string }; children: unknown[] }[]) => {
    for (const element of elements) {
      programs.push(...extractShaderPrograms(element.code?.source));
      visit(element.children as typeof elements);
    }
  };
  programs.push(...extractShaderPrograms(scene.code?.source));
  visit(scene.visuals);
  return programs;
}
