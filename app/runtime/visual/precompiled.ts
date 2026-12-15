import type { CodeModule } from "../../production/types";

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
export function hasValidPrecompiled(module: CodeModule): boolean {
  if (!module.compiled) return false;
  const known = precompiledChecks.get(module);
  if (known && known.source === module.source && known.language === module.language && known.hash === module.compiled.hash)
    return known.valid;
  const valid = module.compiled.hash === sourceDigest(module);
  rememberPrecompiledCheck(module, valid);
  return valid;
}

// Only the dedicated validation worker and the local digest check supply results.
export function rememberPrecompiledCheck(module: CodeModule, valid: boolean) {
  if (module.compiled) precompiledChecks.set(module, { source: module.source, language: module.language, hash: module.compiled.hash, valid });
}
