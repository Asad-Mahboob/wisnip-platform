import { z } from "zod";

const vector = z.tuple([z.number(), z.number(), z.number()]);
export const modelOverrideSchema = z.strictObject({
  position: vector.optional(),
  rotation: vector.optional(),
  scale: vector.optional(),
  visible: z.boolean().optional(),
  color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
});
export const modelOverridesSchema = z.record(z.string().regex(/^0(?:\/[0-9]+)*$/).max(200), modelOverrideSchema)
  .refine((overrides) => Object.keys(overrides).length <= 1000, "Too many model overrides.");
export type ModelOverride = z.infer<typeof modelOverrideSchema>;
export type ModelOverrides = z.infer<typeof modelOverridesSchema>;

export const modelInspectionSchema = z.lazy(() => z.strictObject({
  nodes: z.array(z.strictObject({
    id: z.string().regex(/^0(?:\/[0-9]+)*$/).max(200),
    name: z.string().max(200),
    kind: z.string().max(80),
    position: vector,
    rotation: vector,
    scale: vector,
    visible: z.boolean(),
    materials: z.array(z.string().max(200)).max(32),
    color: z.string().regex(/^#[0-9a-f]{6}$/i).nullable(),
  })).max(1000),
  clips: z.array(z.strictObject({ name: z.string().max(200), duration: z.number().nonnegative() })).max(100),
}));
export type ModelInspection = z.infer<typeof modelInspectionSchema>;
