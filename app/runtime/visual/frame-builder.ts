import type { ActiveVisual, RuntimeSnapshot } from "../production-runtime";

import type { Production } from "../../production";

import { compileVisual } from "./compiler";

import type {
  CompiledVisual,
  VisualContext,
  VisualRenderRequest,
} from "./types";

import type { CompiledVisualResources } from "./resource-compiler";

function buildContext(
  production: Production,

  snapshot: RuntimeSnapshot,

  frame: number,

  durationInFrames: number,

  properties: VisualContext["properties"],
): VisualContext {
  const {
    width,

    height,

    fps,
  } = production.settings;

  return {
    frame,

    time: frame / fps,

    globalFrame: snapshot.clock.frame,

    globalTime: snapshot.clock.time,

    fps,

    width,

    height,

    durationInFrames,

    playing: snapshot.clock.status === "playing",

    properties,
  };
}

function resolveVisual(
  production: Production,

  snapshot: RuntimeSnapshot,

  active: ActiveVisual,

  resources?: CompiledVisualResources,
): CompiledVisual {
  const { element } = active;

  let code = "";

  let resourceModuleId: string | undefined;

  let entryPoint: string | undefined;

  const context = buildContext(
    production,

    snapshot,

    active.localFrame,

    element.durationInFrames,

    element.properties,
  );

  if (element.resourceRefId) {
    const reference = resources?.references.get(element.resourceRefId);

    if (!reference) {
      throw new Error(
        `Visual resource "${element.resourceRefId}" is not prepared.`,
      );
    }

    context.parameters = reference.parameters;

    if (!element.code) {
      resourceModuleId = reference.moduleId;

      entryPoint = reference.entryPoint;
    }
  }

  if (element.code) {
    const result = compileVisual(element.code);

    if (!result.success) {
      throw new Error(result.errors.join("\n"));
    }

    code = result.code;
  }

  return {
    id: element.id,

    code,

    resourceModuleId,

    entryPoint,

    context,

    children: active.children.map((child) =>
      resolveVisual(
        production,

        snapshot,

        child,

        resources,
      ),
    ),
  };
}

export function buildRenderRequest(
  production: Production,

  snapshot: RuntimeSnapshot,

  resources?: CompiledVisualResources,
): VisualRenderRequest {
  let visuals = snapshot.visuals.map((active) =>
    resolveVisual(
      production,

      snapshot,

      active,

      resources,
    ),
  );

  const scene = snapshot.scene;

  if (scene?.scene.code) {
    const compiled = compileVisual(scene.scene.code);

    if (!compiled.success) {
      throw new Error(compiled.errors.join("\n"));
    }

    visuals = [
      {
        id: scene.scene.id,

        code: compiled.code,

        context: buildContext(
          production,

          snapshot,

          scene.localFrame,

          scene.scene.durationInFrames,

          scene.scene.properties,
        ),

        children: visuals,
      },
    ];
  }

  return {
    width: production.settings.width,

    height: production.settings.height,

    visuals,

    modules: resources?.modules,

    imports: resources?.imports,
  };
}
