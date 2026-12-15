import { describe, expect, it } from "vitest";
import { createProduction, createScene, validateProduction } from "../app/production";
import { compileVisual, hasVisualTranspiler, needsTranspiler, sourceDigest, TranspilerUnavailableError } from "../app/runtime/visual/compiler";

describe("published visual precompilation", () => {
  it("compiles published code without loading the TypeScript compiler", async () => {
    const production = createProduction("Precompiled", { fps: 30, width: 640, height: 800 });
    const scene = createScene("Scene", 30);
    scene.code = { language: "tsx", source: "export default function Scene({ frame }: { frame: number }) { return <div>{frame}</div>; }" };
    production.scenes = [scene];

    // Server side: attach compiled output (imports the transpiler there).
    const { precompileProduction } = await import("../app/runtime/visual/precompile.server");
    const published = JSON.parse(JSON.stringify(await precompileProduction(structuredClone(production))));
    const publishedCode = published.scenes[0].code;
    expect(publishedCode.language).toBe("javascript");
    expect(publishedCode.compiled.code).toBe(publishedCode.source);
    expect(publishedCode.compiled.hash).toBe(sourceDigest(publishedCode));

    // The published document still validates and carries the compiled code.
    const result = validateProduction(published);
    expect(result.success).toBe(true);
    const code = (result as { production: typeof production }).production.scenes[0].code!;
    expect(code.compiled?.code).toBeTruthy();
    expect(needsTranspiler(code)).toBe(false);
    const compiled = compileVisual(code);
    expect(compiled.success && compiled.code).toContain("jsx");
  });

  it("ignores stale compiled output whose hash does not match the source", () => {
    const module = {
      language: "javascript" as const,
      source: "module.exports = 2;",
      compiled: { hash: sourceDigest({ language: "javascript", source: "module.exports = 1;" }), code: "module.exports = 1;" },
    };
    if (hasVisualTranspiler()) {
      const compiled = compileVisual(module);
      expect(compiled.success && compiled.code).toContain("2");
    } else {
      expect(() => compileVisual(module)).toThrow(TranspilerUnavailableError);
    }
  });

  it("recompiles a module object whose source was edited in place", async () => {
    await import("../app/runtime/visual/typescript-transpiler");
    const module = { language: "javascript" as const, source: "module.exports = 'a';" };
    expect(compileVisual(module).success && (compileVisual(module) as { code: string }).code).toContain("'a'");
    module.source = "module.exports = 'b';";
    expect((compileVisual(module) as { code: string }).code).toContain("'b'");
  });
});
