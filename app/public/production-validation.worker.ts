/// <reference lib="webworker" />
import { validateProduction } from "../production/validation";
import { validateResource } from "../resources/validation";
import type { ValidationRequest, ValidationResponse } from "./production-validation";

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
      response = result.success ? { id, value: result.production } : { id, issues: result.issues };
    } else {
      const result = validateResource(value);
      response = result.success ? { id, value: result.resource } : { id, issues: result.issues };
    }
  } catch (error) {
    response = { id, issues: [{ path: "", message: error instanceof Error ? error.message : String(error) }] };
  }
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(response);
};
