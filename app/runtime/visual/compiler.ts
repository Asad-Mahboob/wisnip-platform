import ts from "typescript";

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

const compilationCache = new Map<string, CompilationResult>();

const MAX_CACHE_ENTRIES = 128;
const MAX_CACHE_CHARACTERS = 4 * 1024 * 1024;
const weights = new Map<string, number>();
let cachedCharacters = 0;

export function compileVisual(module: CodeModule): CompilationResult {
  const key = `${module.language}:${module.source}`;

  const cached = compilationCache.get(key);

  if (cached) {
    compilationCache.delete(key);
    compilationCache.set(key, cached);
    return cached;
  }

  const extension = {
    javascript: "js",
    typescript: "ts",
    jsx: "jsx",
    tsx: "tsx",
  }[module.language];

  const result = ts.transpileModule(module.source, {
    fileName: `visual.${extension}`,

    reportDiagnostics: true,

    compilerOptions: {
      target: ts.ScriptTarget.ES2022,

      module: ts.ModuleKind.CommonJS,

      jsx: ts.JsxEmit.ReactJSX,

      esModuleInterop: true,

      isolatedModules: true,

      sourceMap: false,

      removeComments: false,
    },
  });

  const errors = (result.diagnostics ?? [])
    .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error)
    .map((diagnostic) =>
      ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
    );

  const compiled: CompilationResult =
    errors.length > 0
      ? {
          success: false,
          errors,
        }
      : {
          success: true,
          code: result.outputText,
        };

  const weight = key.length + (compiled.success ? compiled.code.length :
    compiled.errors.reduce((sum, message) => sum + message.length, 0));
  if (weight <= MAX_CACHE_CHARACTERS) {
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

  return compiled;
}

export function clearCompilationCache(): void {
  compilationCache.clear();
  weights.clear();
  cachedCharacters = 0;
}
