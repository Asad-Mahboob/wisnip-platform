import type { z } from "zod";
import type { themeSchema } from "./theme-schema";

const fonts = { system: 'system-ui, sans-serif', serif: 'Georgia, serif', mono: 'ui-monospace, monospace' };
export type EditionStyle = ReturnType<typeof editionStyle>;
export type ProductionPresentation = "library" | "exploration";

export function editionStyle(edition?: { accent: string; page: string; text: string; theme?: z.infer<typeof themeSchema> }) {
  if (!edition) return {};
  const fallback = { primary: edition.accent, page: edition.page, text: edition.text };
  return Object.fromEntries([
    ...(["light", "dark"] as const).flatMap(mode => Object.entries(edition.theme?.[mode] ?? fallback)
      .filter(([, value]) => value).map(([key, value]) => [`--edition-${mode}-${key}`, value])),
    ["--edition-heading", fonts[edition.theme?.heading ?? "system"]],
    ["--edition-body", fonts[edition.theme?.body ?? "system"]],
  ]);
}
