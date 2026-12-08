import ts from "typescript";

import type { CodeModule } from "../../production/types";

import { installVisualTranspiler, type CompilationResult } from "./compiler";

export function transpileVisual(module: CodeModule): CompilationResult {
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

  return errors.length > 0
    ? { success: false, errors }
    : { success: true, code: result.outputText };
}

export function installTypeScriptTranspiler(): void {
  installVisualTranspiler(transpileVisual);
}

// Importing this module (Studio, server precompilation) makes compilation
// synchronous everywhere.
installTypeScriptTranspiler();
