import { z } from "zod";
import { clipIssues, PROCEDURAL_CLIPS, type AnimationClipData } from "./clips";
import { FACE_CHANNELS, VISEMES } from "./face";
import { JOINTS } from "./joints";
import { ANIMATION_FORMAT, CHARACTER_FORMAT, RENDER_PRESETS, resolveCharacterDocument, type AnimationDocument, type CharacterDocument, type RenderPresetName } from "./definition";

export * from "./definition";

// Validation of character and animation documents (authoring, saving, AI tools).

let schemas: ReturnType<typeof createSchemas> | undefined;

function createSchemas() {
  const color = z.string().regex(/^#[0-9a-f]{6}$/i);
  const unit = (min: number, max: number) => z.number().min(min).max(max);
  const vec3 = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
  const name = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/);
  const faceState = z.partialRecord(z.enum(FACE_CHANNELS), unit(-1, 1));
  const keys = (width: number) => z.array(z.array(z.number().finite()).length(width)).max(2000);
  const clip = z.strictObject({
    name: z.string().min(1).max(80), duration: unit(0.01, 600), loop: z.boolean(),
    interpolation: z.enum(["smooth", "linear", "step"]).optional(),
    tracks: z.partialRecord(z.enum(JOINTS), keys(4)),
    root: keys(4).optional(), rootYaw: keys(2).optional(),
    face: z.partialRecord(z.enum(FACE_CHANNELS), keys(2)).optional(),
  });
  const shade = z.strictObject({ color, shadow: color });
  const point = z.tuple([unit(-10, 10), unit(-10, 10), unit(-10, 10)]);
  const character = z.strictObject({
    format: z.literal(CHARACTER_FORMAT), version: z.literal(1),
    geometry: z.strictObject({
      dependency: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/),
      faceChannels: z.array(z.enum(FACE_CHANNELS)).max(FACE_CHANNELS.length).optional(),
      joints: z.partialRecord(z.enum(JOINTS), point).optional(),
      head: z.strictObject({ center: point, radius: unit(0.001, 10) }).optional(),
      chains: z.array(z.strictObject({ name, kind: z.enum(["hair", "cloth"]), parent: z.enum(JOINTS),
        points: z.array(point).min(2).max(9),
      })).max(24).optional(),
    }).optional(),
    notes: z.string().max(4000).optional(),
    body: z.strictObject({ height: unit(1.1, 2.3), headScale: unit(0.7, 1.5), shoulders: unit(0.7, 1.4), hips: unit(0.7, 1.4),
      waist: unit(0.7, 1.4), chest: unit(0.6, 1.5), limbs: unit(0.7, 1.4), legLength: unit(0.8, 1.25), armLength: unit(0.85, 1.2) }),
    skin: shade,
    face: z.strictObject({ shape: z.enum(["soft", "sharp", "round"]), eyeSize: unit(0.6, 1.6), eyeSpacing: unit(0.7, 1.3),
      eyeHeight: unit(-1, 1), eyeTilt: unit(-1, 1), iris: color, irisDark: color, pupil: unit(0.2, 1), highlight: unit(0, 1),
      lash: color, brow: color, browThickness: unit(0.4, 2), mouthSize: unit(0.5, 1.6), blush: color }),
    hair: z.strictObject({ style: z.enum(["long", "bob", "ponytail", "short"]), bangs: z.enum(["straight", "split", "side"]),
      color, shadow: color, highlight: color, length: unit(0.5, 1.6), volume: unit(0.7, 1.4) }),
    outfit: z.strictObject({
      top: z.strictObject({ style: z.enum(["jacket", "blouse", "hoodie"]), color, shadow: color, accent: color }),
      bottom: z.strictObject({ style: z.enum(["skirt", "shorts", "trousers"]), color, shadow: color }),
      legs: shade, shoes: shade,
      accessories: z.array(z.strictObject({ type: z.enum(["ribbon", "scarf", "hairclip"]), color })).max(6),
    }),
    rendering: z.strictObject({ preset: z.enum(Object.keys(RENDER_PRESETS) as [RenderPresetName, ...RenderPresetName[]]),
      bands: z.int().min(2).max(4), softness: unit(0, 0.5), shadowStrength: unit(0, 1), rim: unit(0, 2), rimColor: color,
      outline: unit(0, 0.02), outlineColor: color, hairShine: unit(0, 1), lightDirection: vec3 }),
    secondary: z.strictObject({ enabled: z.boolean(), hairStiffness: unit(0, 1), clothStiffness: unit(0, 1), damping: unit(0, 1),
      gravity: unit(0, 2), wind: vec3 }),
    expressions: z.record(name, faceState).refine((value) => Object.keys(value).length <= 32, "At most 32 custom expressions."),
    mouthShapes: z.partialRecord(z.enum(VISEMES), z.strictObject({ open: unit(0, 1), wide: unit(0, 1), round: unit(0, 1) })),
    clips: z.record(name, clip).refine((value) => Object.keys(value).length <= 32, "At most 32 embedded clips."),
    attachments: z.record(name, z.strictObject({ joint: z.enum(JOINTS), offset: vec3, rotation: vec3 }))
      .refine((value) => Object.keys(value).length <= 16, "At most 16 attachment points."),
    rig: z.discriminatedUnion("source", [
      z.strictObject({ source: z.literal("procedural") }),
      z.strictObject({ source: z.literal("model"), model: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
        boneMap: z.partialRecord(z.enum(JOINTS), z.string().min(1).max(200)),
        morphMap: z.record(z.enum([...FACE_CHANNELS, ...VISEMES]), z.array(z.strictObject({ target: z.string().min(1).max(200), scale: unit(-2, 2) })).max(8)),
        scale: unit(0.001, 1000) }),
    ]),
    bindings: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().regex(/^[a-zA-Z]+(\.[a-zA-Z]+){0,3}$/))
      .refine((value) => Object.keys(value).length <= 32, "At most 32 parameter bindings."),
  });
  const animation = z.strictObject({ format: z.literal(ANIMATION_FORMAT), version: z.literal(1), clip });
  return { character, animation };
}

export type DocumentIssue = { path: string; message: string };
export type DocumentResult<T> = { success: true; document: T } | { success: false; issues: DocumentIssue[] };

function zodIssues(error: z.ZodError): DocumentIssue[] {
  return error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
}

function readPath(document: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined, document);
}

export function validateCharacterDocument(input: unknown): DocumentResult<CharacterDocument> {
  const parsed = (schemas ??= createSchemas()).character.safeParse(input);
  if (!parsed.success) return { success: false, issues: zodIssues(parsed.error) };
  const document = parsed.data as CharacterDocument;
  const issues: DocumentIssue[] = [];
  if (document.geometry) {
    if (document.rig.source !== "procedural") issues.push({ path: "geometry", message: "Geometry modules require the native rig." });
    const names = new Set<string>();
    for (const [i, chain] of (document.geometry.chains ?? []).entries()) {
      if (names.has(chain.name) || chain.points.some((p, j) => j && p.every((v, k) => v === chain.points[j-1][k])))
        issues.push({ path: "geometry.chains." + i, message: "Use unique chain names and nonzero segments." });
      names.add(chain.name);
    }
  }
  for (const [key, clip] of Object.entries(document.clips)) {
    if (PROCEDURAL_CLIPS[key]) issues.push({ path: `clips.${key}`, message: "Embedded clips cannot replace a built-in clip name." });
    for (const message of clipIssues(clip, `clips.${key}`)) issues.push({ path: `clips.${key}`, message });
  }
  for (const [parameter, path] of Object.entries(document.bindings)) {
    const value = readPath(document, path);
    if (path.split(".")[0] === "geometry" || value === undefined || (typeof value === "object" && value !== null))
      issues.push({ path: `bindings.${parameter}`, message: `"${path}" is not a settable character property.` });
  }
  return issues.length ? { success: false, issues } : { success: true, document };
}

export function validateAnimationDocument(input: unknown): DocumentResult<AnimationDocument> {
  const parsed = (schemas ??= createSchemas()).animation.safeParse(input);
  if (!parsed.success) return { success: false, issues: zodIssues(parsed.error) };
  const issues = clipIssues(parsed.data.clip as AnimationClipData).map((message) => ({ path: "clip", message }));
  return issues.length ? { success: false, issues } : { success: true, document: parsed.data as AnimationDocument };
}

/**
 * Applies a reference's parameter values through the document's bindings and validates the
 * result, so a production can restyle a character (hair colour, outfit colour) without a
 * new revision. Unknown parameters are ignored here: the resource parameter system already
 * rejected them.
 */
export function applyBindings(document: CharacterDocument, parameters: Record<string, unknown>): CharacterDocument {
  return checked(resolveCharacterDocument(document, parameters));
}
function checked(result: CharacterDocument): CharacterDocument {
  const validated = validateCharacterDocument(result);
  if (!validated.success) throw new Error("Character parameters are invalid: " + validated.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; "));
  return validated.document;
}

/** Validates the semantic payload of a resource whose data declares a character or animation format. */
export function semanticResourceIssues(resource: { kind: string; dependencies?: { alias: string }[]; source: { type: string; data?: unknown } }): DocumentIssue[] {
  if (resource.source.type !== "data") return [];
  const format = (resource.source.data as { format?: unknown } | undefined)?.format;
  if (format === CHARACTER_FORMAT) {
    if (resource.kind !== "character") return [{ path: "kind", message: "Character documents require the character kind." }];
    const result = validateCharacterDocument(resource.source.data);
    if (!result.success) return result.issues.map((issue) => ({ path: "source.data." + issue.path, message: issue.message }));
    const geometry = result.document.geometry;
    if (geometry && !resource.dependencies?.some(dep => dep.alias === geometry.dependency))
      return [{ path: "source.data.geometry.dependency", message: "Declare a pinned geometry module dependency." }];
    if (result.document.rig.source === "model")
      return [{ path: "source.data.rig.source", message: "Model (GLB) rigs are described by the schema but the runtime backend is not implemented yet; use the procedural rig." }];
    return [];
  }
  if (format === ANIMATION_FORMAT) {
    if (resource.kind !== "animation") return [{ path: "kind", message: "Animation documents require the animation kind." }];
    const result = validateAnimationDocument(resource.source.data);
    return result.success ? [] : result.issues.map((issue) => ({ path: "source.data." + issue.path, message: issue.message }));
  }
  return [];
}

