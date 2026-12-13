import type { ActiveVisual, RuntimeSnapshot } from "../production-runtime";

import type { Production } from "../../production";

import { compileVisual } from "./compiler";

import type {
  CompiledVisual,
  VisualContext,
  VisualRenderRequest,
} from "./types";

import type { CompiledVisualResources } from "./resource-compiler";
import { authoredViewport, type VisualViewport } from "./viewport";
import { detailScale, type VisualQuality } from "../performance/quality-controller";

function buildContext(
  production: Production,

  snapshot: RuntimeSnapshot,

  frame: number,

  durationInFrames: number,

  properties: VisualContext["properties"],
  quality?: VisualQuality,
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
    ...(quality && { quality }),
    ...(snapshot.interaction && { interaction: snapshot.interaction }),
  };
}

function resolveVisual(
  production: Production,

  snapshot: RuntimeSnapshot,

  active: ActiveVisual,

  resources?: CompiledVisualResources,
  quality?: VisualQuality,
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
    quality,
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

    children: resolveVisuals(production, snapshot, active.children, resources, quality),
  };
}

function resolveVisuals(
  production: Production,
  snapshot: RuntimeSnapshot,
  activeVisuals: readonly ActiveVisual[],
  resources?: CompiledVisualResources,
  quality?: VisualQuality,
): CompiledVisual[] {
  const visuals: CompiledVisual[] = [];
  for (const active of activeVisuals) {
    if (detailScale(quality, active.element.properties?.importance) > 0) {
      visuals.push(resolveVisual(production, snapshot, active, resources, quality));
    }
  }
  return visuals;
}

/** Gives every visual the stage it renders for (responsive productions change size with the display). */
function applyViewport(visuals: CompiledVisual[], viewport: VisualViewport) {
  for (const visual of visuals) {
    visual.context.width = viewport.width;
    visual.context.height = viewport.height;
    visual.context.viewport = viewport;
    applyViewport(visual.children, viewport);
  }
}

export function buildRenderRequest(
  production: Production,

  snapshot: RuntimeSnapshot,

  resources?: CompiledVisualResources,
  quality?: VisualQuality,
  viewport: VisualViewport = authoredViewport(production.settings),
): VisualRenderRequest {
  const scene = snapshot.scene;
  const sceneVisible = !scene?.scene.code || detailScale(quality, scene.scene.properties?.importance) > 0;
  let visuals = sceneVisible ? resolveVisuals(production, snapshot, snapshot.visuals, resources, quality) : [];

  if (sceneVisible && scene?.scene.code) {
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
          quality,
        ),

        children: visuals,
      },
    ];
  }

  applyViewport(visuals, viewport);

  return {
    width: viewport.width,

    height: viewport.height,

    visuals,

    modules: resources?.modules,

    imports: resources?.imports,

    scene: scene?.scene.id,
  };
}
