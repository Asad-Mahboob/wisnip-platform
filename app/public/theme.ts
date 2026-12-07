import { z } from "zod";
const color = z.string().regex(/^#[a-f\d]{6}$/i).or(z.literal(""));
export const paletteSchema = z.object({
  primary: color, secondary: color, page: color, surface: color, border: color, text: color, muted: color,
}).partial();
export const fontSchema = z.enum(["system", "serif", "mono"]);
export const themeSchema = z.object({
  light: paletteSchema, dark: paletteSchema, heading: fontSchema, body: fontSchema,
});
export const paletteKeys = Object.keys(paletteSchema.shape) as (keyof z.infer<typeof paletteSchema>)[];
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
