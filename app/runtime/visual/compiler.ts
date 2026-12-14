import type { CodeModule } from "../../production/types";

export type CompilationResult =
  | {
      success: true;
      code: string;
    }
  | {
      success: false;
      errors: string[];
    };

/**
 * Transpiles a code module. The TypeScript implementation lives in
 * `typescript-transpiler.ts` and is loaded on demand, because the compiler is
 * several megabytes and published productions arrive precompiled.
 */
export type VisualTranspiler = (module: CodeModule) => CompilationResult;

export class TranspilerUnavailableError extends Error {
  constructor() {
    super("The visual code compiler is not loaded.");
    this.name = "TranspilerUnavailableError";
  }
}

let transpiler: VisualTranspiler | null = null;
let loading: Promise<void> | null = null;

export function installVisualTranspiler(value: VisualTranspiler): void {
  transpiler = value;
}

export function hasVisualTranspiler(): boolean {
  return transpiler !== null;
}

export function loadVisualTranspiler(): Promise<void> {
  if (transpiler) return Promise.resolve();
  loading ??= import("./typescript-transpiler")
    .then(module => module.installTypeScriptTranspiler())
    .catch(error => {
      loading = null;
      throw error;
    });
  return loading;
}

/** FNV-1a (32-bit) digest used to bind precompiled output to its source. */
export function sourceDigest(module: Pick<CodeModule, "language" | "source">): string {
  let hash = 0x811c9dc5;
  const text = module.language + ":" + module.source;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0") + ":" + text.length.toString(36);
}

// Whether a module's precompiled output matches its source. The digest walks the whole source,
// and startup asks twice per module (needsTranspiler, then compileVisual): it is computed once.
const precompiledChecks = new WeakMap<CodeModule, { source: string; language: string; hash: string; valid: boolean }>();
function hasValidPrecompiled(module: CodeModule): boolean {
  if (!module.compiled) return false;
  const known = precompiledChecks.get(module);
  if (known && known.source === module.source && known.language === module.language && known.hash === module.compiled.hash)
    return known.valid;
  const valid = module.compiled.hash === sourceDigest(module);
  precompiledChecks.set(module, { source: module.source, language: module.language, hash: module.compiled.hash, valid });
  return valid;
}

const compilationCache = new Map<string, CompilationResult>();
// Per-object cache: frame building calls compileVisual for every active visual
// on every frame, so lookups must not rebuild or rehash the source string.
// The stored source guards against in-place edits of a module object.
const moduleCache = new WeakMap<CodeModule, { source: string; language: string; result: CompilationResult }>();

function cacheModule(module: CodeModule, result: CompilationResult): CompilationResult {
  moduleCache.set(module, { source: module.source, language: module.language, result });
  return result;
}

function knownModule(module: CodeModule): CompilationResult | undefined {
  const entry = moduleCache.get(module);
  return entry && entry.source === module.source && entry.language === module.language ? entry.result : undefined;
}

const MAX_CACHE_ENTRIES = 128;
const MAX_CACHE_CHARACTERS = 4 * 1024 * 1024;
const weights = new Map<string, number>();
let cachedCharacters = 0;

function remember(key: string, compiled: CompilationResult) {
  const weight = key.length + (compiled.success ? compiled.code.length :
    compiled.errors.reduce((sum, message) => sum + message.length, 0));
  if (weight > MAX_CACHE_CHARACTERS) return;
  while (compilationCache.size >= MAX_CACHE_ENTRIES || cachedCharacters + weight > MAX_CACHE_CHARACTERS) {
    const oldest = compilationCache.keys().next().value!;
    cachedCharacters -= weights.get(oldest)!;
    weights.delete(oldest);
    compilationCache.delete(oldest);
  }
  compilationCache.set(key, compiled);
  weights.set(key, weight);
  cachedCharacters += weight;
}

export function compileVisual(module: CodeModule): CompilationResult {
  const known = knownModule(module);
  if (known) return known;

  if (module.compiled && hasValidPrecompiled(module)) {
    return cacheModule(module, { success: true, code: module.compiled.code });
  }

  const key = `${module.language}:${module.source}`;

  const cached = compilationCache.get(key);

  if (cached) {
    compilationCache.delete(key);
    compilationCache.set(key, cached);
    return cacheModule(module, cached);
  }

  if (!transpiler) throw new TranspilerUnavailableError();

  const compiled = transpiler(module);
  remember(key, compiled);
  return cacheModule(module, compiled);
}

/** True when compiling this module would require the on-demand transpiler. */
export function needsTranspiler(module: CodeModule): boolean {
  if (transpiler || knownModule(module)) return false;
  if (module.compiled && hasValidPrecompiled(module)) return false;
  return !compilationCache.has(`${module.language}:${module.source}`);
}

export function clearCompilationCache(): void {
  compilationCache.clear();
  weights.clear();
  cachedCharacters = 0;
}
