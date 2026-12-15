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
