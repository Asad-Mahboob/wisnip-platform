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

export function compileVisual(module: CodeModule): CompilationResult {
  const key = `${module.language}:${module.source}`;

  const cached = compilationCache.get(key);

  if (cached) {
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

  if (compilationCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = compilationCache.keys().next().value;

    if (oldest !== undefined) {
      compilationCache.delete(oldest);
    }
  }

  compilationCache.set(key, compiled);

  return compiled;
}

export function clearCompilationCache(): void {
  compilationCache.clear();
}
