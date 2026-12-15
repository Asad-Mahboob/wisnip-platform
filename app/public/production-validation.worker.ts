/// <reference lib="webworker" />
import { validateProduction } from "../production/validation";
import { validateResource } from "../resources/validation";
import type { ValidationRequest, ValidationResponse } from "./production-validation";

import type { CodeModule, Production, VisualElement } from "../production/types";
import { hasValidPrecompiled } from "../runtime/visual/precompiled";

// Check the source bindings on the worker before handing off to React. Never
// take a validity flag from the document. Missing or stale output falls back
// to the compiler's normal checks and on-demand transpiler.
function checkedModules(production: Production) {
  const checked: CodeModule[] = [];
  function visit(visuals: VisualElement[]) {
    for (const visual of visuals) {
      if (visual.code && hasValidPrecompiled(visual.code)) checked.push(visual.code);
      visit(visual.children);
    }
  }
  for (const scene of production.scenes) {
    if (scene.code && hasValidPrecompiled(scene.code)) checked.push(scene.code);
    visit(scene.visuals);
  }
  return checked;
}

// The same schemas the server applies before serving a production or resource.
// Running them here keeps schema construction and parsing off the main thread.
self.onmessage = (event: MessageEvent<ValidationRequest>) => {
  const { id, kind, json } = event.data;
  let response: ValidationResponse;
  try {
    // A raw response body is parsed here, off the main thread.
    const value = json !== undefined ? JSON.parse(json) as unknown : event.data.value;
    if (kind === "production") {
      const result = validateProduction(value);
      response = result.success ? { id, value: result.production, checked: checkedModules(result.production) } : { id, issues: result.issues };
    } else {
      const result = validateResource(value);
      response = result.success ? { id, value: result.resource } : { id, issues: result.issues };
    }
  } catch (error) {
    response = { id, issues: [{ path: "", message: error instanceof Error ? error.message : String(error) }] };
  }
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(response);
};
