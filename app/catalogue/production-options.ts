import type { Draft, ProductionLink } from "./model";

export const productionFields = ["summary", "exploration", "production", "trailer", "environment"] as const;
export type ProductionField = typeof productionFields[number];

export type ProductionOption = {
  id: string;
  revision_id: string;
  title: string;
  label: string | null;
  version: number;
  mode: string;
};

export function supportsProductionField(field: ProductionField, mode: string) {
  if (field === "summary") return mode === "timeline";
  if (field === "exploration") return mode === "interactive" || mode === "hybrid";
  if (field === "production" || field === "trailer") return mode === "timeline" || mode === "hybrid";
  return true;
}

export function productionField(draft: Draft | undefined, field: ProductionField) {
  return (draft as Partial<Record<ProductionField, ProductionLink | null>> | undefined)?.[field];
}
