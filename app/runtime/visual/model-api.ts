import type { ModelOverrides } from "../../resources/model-overrides";
import { ModelManager } from "./model-manager";

import type { PreparedVisualModels } from "./model-preparation";

const manager = new ModelManager();

let overrides: Record<string, ModelOverrides> = Object.create(null);
let aliases: Record<string, string> = Object.create(null);

export async function registerModels(
  prepared: PreparedVisualModels,
): Promise<void> {
  for (const model of prepared.models) {
    await manager.register(model.id, model.buffer);
  }

  overrides = Object.assign(Object.create(null), prepared.overrides);
  aliases = Object.assign(Object.create(null), prepared.aliases);
}

export function instantiateModel(referenceId: string) {
  const id = aliases[referenceId];

  if (!id) {
    throw new Error(`Unknown model reference: ${referenceId}`);
  }

  return manager.instantiate(id, overrides[referenceId]);
}

export function hasModel(referenceId: string): boolean {
  const id = aliases[referenceId];

  return Boolean(id && manager.has(id));
}

export function getModelDiagnostics() {
  return manager.getDiagnostics();
}

export function disposeModels(): void {
  manager.dispose();

  aliases = Object.create(null);
  overrides = Object.create(null);
}
