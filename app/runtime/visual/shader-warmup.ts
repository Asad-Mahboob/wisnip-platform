// Shader warm-up. Scenes that drive WebGL directly compile their programs
// synchronously when they mount (compileShader/linkProgram followed by a
// status query). On ANGLE/Direct3D a large full-screen shader takes tens of
// seconds to compile, during which the sandbox cannot render or acknowledge
// anything. Compiling the same GLSL earlier with KHR_parallel_shader_compile
// can prime the browser or driver's cache for the scene's later link. Cache
// reuse depends on both the browser and the driver.
//
// Only exact string literals are warmed: a program assembled at run time
// cannot be predicted and is simply compiled by the scene as before. The
// warmer never executes authored code; it compiles GLSL, which WebGL is
// designed to accept from untrusted pages.

export type ShaderProgram = Readonly<{ version: 1 | 2; vertex: string; fragment: string }>;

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
  const found = new Set<string>();
  const literal = /"((?:[^"\\\n]|\\[\s\S])*)"|'((?:[^'\\\n]|\\[\s\S])*)'|`((?:[^`\\$]|\\[\s\S]|\$(?!\{))*)`/g;
  for (const match of source.matchAll(literal)) {
    const body = match[1] ?? match[2] ?? match[3];
    if (!body || body.length < 24 || !body.includes("main")) continue;
    const value = decodeLiteral(body);
    if (value && /\bvoid\s+main\s*\(/.test(value)) found.add(value);
  }
  return [...found];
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

type Waiter = { priority: number; owner: object; finish: () => void };
type Entry = { program: ShaderProgram; state: "queued" | "compiling" | "ready" | "failed"; queuedAt: number; waiters: Set<Waiter> };
type CompileSample = { at: number; queueMs: number; submissionMs: number; completionMs: number; ok: boolean };

const programKeys = new WeakMap<ShaderProgram, string>();
function keyOf(program: ShaderProgram): string {
  let key = programKeys.get(program);
  if (key === undefined) {
    key = program.version + "\u0000" + program.vertex + "\u0000" + program.fragment;
    programKeys.set(program, key);
  }
  return key;
}
const MAX_ENTRIES = 96;

/**
 * Compiles programs in priority order (lowest first) and polls completion with
 * timers, so the page is never blocked.
 *
 * Foreground work (priority <= 0: the scene on screen or about to be) runs
 * alone: on ANGLE/Direct3D 11 with Intel UHD, compiling five shaders at once
 * stretched the opening shader from 12.6 s to 41.7 s. Upcoming-scene work
 * (priority > 0) runs two programs at a time when nothing is in the
 * foreground: two late Death of a Star shaders finished in 45.6 s together
 * against 61.3 s one after the other. A program already submitted to the
 * driver cannot be cancelled, so background work never starts while
 * foreground work is waiting.
 */
class ShaderWarmer {
  private entries = new Map<string, Entry>();
  private contexts: Partial<Record<1 | 2, { gl: WebGLRenderingContext | WebGL2RenderingContext; ext: { COMPLETION_STATUS_KHR: number } } | null>> = {};
  private readonly inFlight = new Set<Entry>();
  private readonly backgroundSlots = typeof navigator !== "undefined" && (navigator.hardwareConcurrency ?? 0) >= 4 ? 2 : 1;
  readonly log: CompileSample[] = [];
  private readonly samplesByOwner = new WeakMap<object, CompileSample[]>();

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

  /** Queues programs; resolves when all are compiled (or cannot be warmed). */
  prepare(programs: ShaderProgram[], priority: number, signal: AbortSignal, owner: object): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    const pending: Promise<void>[] = [];
    for (const program of programs) {
      const key = keyOf(program);
      let entry = this.entries.get(key);
      if (!entry) {
        if (this.contexts[program.version] === null) continue;
        if (this.entries.size >= MAX_ENTRIES) this.evict();
        entry = { program, state: "queued", queuedAt: performance.now(), waiters: new Set() };
        this.entries.set(key, entry);
      }
      if (entry.state === "ready" || entry.state === "failed") continue;
      const target = entry;
      pending.push(new Promise<void>((resolve) => {
        const finish = () => {
          signal.removeEventListener("abort", finish);
          target.waiters.delete(waiter);
          if (!target.waiters.size && target.state === "queued") this.entries.delete(key);
          resolve();
          // An abandoned foreground request may unblock background work.
          if (signal.aborted) this.schedule();
        };
        const waiter = { priority, owner, finish };
        target.waiters.add(waiter);
        signal.addEventListener("abort", finish, { once: true });
      }));
    }
    this.schedule();
    return Promise.all(pending).then(() => undefined);
  }

  /** True when every program is compiled or cannot be warmed here. */
  isReady(programs: ShaderProgram[]): boolean {
    return programs.every((program) => {
      const entry = this.entries.get(keyOf(program));
      return entry ? entry.state === "ready" || entry.state === "failed" : this.contexts[program.version] === null;
    });
  }

  metrics(owner: object) {
    const counts = { queued: 0, compiling: 0, ready: 0, failed: 0 };
    for (const entry of this.entries.values()) counts[entry.state]++;
    const samples = this.samplesByOwner.get(owner) ?? [];
    return { ...counts, last: samples.at(-1) ?? null,
      maxCompletionMs: samples.length ? Math.max(...samples.map(sample => sample.completionMs)) : null };
  }

  private evict() {
    for (const [key, entry] of this.entries) if (entry.state === "ready" || entry.state === "failed") { this.entries.delete(key); if (this.entries.size < MAX_ENTRIES) return; }
  }

  private priorityOf(entry: Entry): number {
    let priority = Infinity;
    for (const waiter of entry.waiters) priority = Math.min(priority, waiter.priority);
    return priority;
  }

  private scheduled = false;
  /** Requests made in the same task are prioritised together before any starts. */
  private schedule() {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => { this.scheduled = false; this.start(); });
  }

  /** Starts as much queued work as the foreground/background policy allows. */
  private start() {
    for (;;) {
      let next: Entry | undefined;
      let priority = Infinity;
      for (const entry of this.entries.values()) {
        if (entry.state !== "queued") continue;
        const value = this.priorityOf(entry);
        if (value < priority) { next = entry; priority = value; }
      }
      if (!next) return;
      let foreground = false;
      for (const entry of this.inFlight) if (this.priorityOf(entry) <= 0) foreground = true;
      if (priority <= 0 ? foreground : foreground || this.inFlight.size >= this.backgroundSlots) return;
      const entry = next;
      this.inFlight.add(entry);
      void this.compile(entry).finally(() => {
        this.inFlight.delete(entry);
        this.schedule();
      });
    }
  }

  private async compile(entry: Entry) {
    const dequeued = performance.now();
    const context = this.context(entry.program.version);
    entry.state = "compiling";
    if (!context) { this.finish(entry, "failed"); return; }
    const { gl, ext } = context;
    const started = performance.now();
    const shaders: WebGLShader[] = [];
    let program: WebGLProgram | null = null;
    let submitted: number | undefined;
    let ok = false;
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
      submitted = performance.now();
      while (!gl.getProgramParameter(program, ext.COMPLETION_STATUS_KHR)) {
        if (gl.isContextLost()) throw new Error("context lost");
        // Completion of a program someone is waiting on is noticed sooner.
        await new Promise((resolve) => setTimeout(resolve, this.priorityOf(entry) <= 0 ? 16 : 100));
      }
      ok = !!gl.getProgramParameter(program, gl.LINK_STATUS);
    } catch {
      if (gl.isContextLost()) this.contexts[entry.program.version] = undefined;
    } finally {
      const at = performance.now();
      const sample = { at, queueMs: dequeued - entry.queuedAt,
        submissionMs: (submitted ?? at) - started, completionMs: at - started, ok };
      this.log.push(sample);
      if (this.log.length > 32) this.log.shift();
      for (const owner of new Set(Array.from(entry.waiters, waiter => waiter.owner))) {
        const history = this.samplesByOwner.get(owner) ?? [];
        history.push(sample);
        if (history.length > 32) history.shift();
        this.samplesByOwner.set(owner, history);
      }
      this.finish(entry, ok ? "ready" : "failed");
      // A browser or driver cache can outlive these temporary WebGL objects.
      if (program) gl.deleteProgram(program);
      for (const shader of shaders) gl.deleteShader(shader);
    }
  }

  private finish(entry: Entry, state: "ready" | "failed") {
    entry.state = state;
    for (const waiter of entry.waiters) waiter.finish();
  }
}

let warmer: ShaderWarmer | undefined;
/** One warmer per page for shared queuing and deduplication. */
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
