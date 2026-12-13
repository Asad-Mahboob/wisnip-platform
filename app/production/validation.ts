import { z } from "zod";

import type { JsonValue, VisualElement, Production } from "./types";
import { interactionSchema, validateInteraction } from "./interaction";

// Schemas are built on first use: constructing them costs measurable main-thread
// time, and public playback validates in a worker instead (production-validation.ts).
let productionSchema: ReturnType<typeof createProductionSchema> | undefined;

function createProductionSchema() {
  const id = z.string().min(1);

  const frame = z.number().int().nonnegative();

  const duration = z.number().int().positive();

  const jsonValue: z.ZodType<JsonValue> = z.lazy(() =>
    z.union([
      z.string(),
      z.number(),
      z.boolean(),
      z.null(),
      z.array(jsonValue),
      z.record(z.string(), jsonValue),
    ]),
  );

  const properties = z.record(z.string(), jsonValue);

  const codeModule = z.strictObject({
    language: z.enum(["javascript", "typescript", "jsx", "tsx"]),

    source: z.string().min(1),

    compiled: z.strictObject({ hash: z.string().max(64), code: z.string() }).optional(),
  });

  const resourceReference = z.strictObject({
    id,
    resourceId: id,
    revisionId: id,
    parameters: properties,
  });

  const visualElement: z.ZodType<VisualElement> = z.lazy(() =>
    z.strictObject({
      id,
      name: z.string(),

      enabled: z.boolean(),

      startFrame: frame,
      durationInFrames: duration,

      code: codeModule.optional(),
      resourceRefId: id.optional(),

      properties,

      children: z.array(visualElement),
    }),
  );

  const audioSource = z.discriminatedUnion("type", [
    z.strictObject({
      type: z.literal("resource"),
      resourceRefId: id,
    }),

    z.strictObject({
      type: z.literal("narration"),

      text: z.string().min(1),
      language: z.string().min(1),
      voice: z.string().min(1),

      preparedResourceRefId: id.optional(),
      preparedKey: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    }),

    z.strictObject({
      type: z.literal("code"),
      code: codeModule,
    }),
  ]);

  const audioElement = z.strictObject({
    id,
    name: z.string(),

    enabled: z.boolean(),

    category: z.enum([
      "narration",
      "dialogue",
      "score",
      "soundtrack",
      "effect",
      "ambience",
    ]),

    source: audioSource,

    startFrame: frame,
    durationInFrames: duration,

    offsetInSeconds: z.number().nonnegative(),

    volume: z.number().nonnegative(),
    pan: z.number().min(-1).max(1),

    fadeInFrames: frame,
    fadeOutFrames: frame,

    loop: z.boolean(),

    properties,
  });

  const subtitleCue = z.strictObject({
    id,
    text: z.string(),
    libraryReferences: z.array(z.strictObject({
      entryId: z.uuid(),
      start: z.int().nonnegative(),
      end: z.int().positive(),
    })).max(24).optional(),

    startFrame: frame,
    durationInFrames: duration,
  }).refine(cue => {
    let end = 0;
    for (const reference of cue.libraryReferences ?? []) {
      if (reference.start < end || reference.end <= reference.start || reference.end > cue.text.length ||
        !cue.text.slice(reference.start, reference.end).trim()) return false;
      end = reference.end;
    }
    return true;
  }, { path: ["libraryReferences"], message: "Use ordered, non-overlapping ranges within the subtitle text." });

  const subtitleTrack = z.strictObject({
    id,

    language: z.string().min(1),
    label: z.string(),

    cues: z.array(subtitleCue),

    style: properties,
  });

  const productionScene = z.strictObject({
    id,
    name: z.string(),

    durationInFrames: duration,

    code: codeModule.optional(),
      prerender: z.strictObject({
        resourceId: id,
        revisionId: id,
        fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
        mode: z.enum(["coded", "video"]),
      }).optional(),

    visuals: z.array(visualElement),
    audio: z.array(audioElement),
    subtitles: z.array(subtitleTrack),

    properties,
  });

  const productionSchema = z
    .strictObject({
      format: z.literal("wisnip-production"),
      version: z.literal(1),

      id,
      title: z.string().min(1),
      description: z.string(),

      settings: z.strictObject({
        width: z.number().int().positive(),
        height: z.number().int().positive(),

        fps: z.number().int().positive().max(240),

        mode: z.enum(["timeline", "interactive", "hybrid"]),

        responsive: z.strictObject({
          minAspect: z.number().min(0.2).max(5),
          maxAspect: z.number().min(0.2).max(5),
        }).refine(range => range.minAspect <= range.maxAspect, "minAspect must not exceed maxAspect").optional(),
      }),

      resources: z.array(resourceReference),

      scenes: z.array(productionScene).min(1),

      properties,

      interaction: interactionSchema.optional(),
    })
    .superRefine((production, context) => {
      const ids = new Set<string>();
      const resourceIds = new Set<string>();

      function issue(path: (string | number)[], message: string) {
        context.addIssue({
          code: "custom",
          path,
          message,
        });
      }

      function checkId(value: string, path: (string | number)[]) {
        if (ids.has(value)) {
          issue(path, `Duplicate ID: ${value}`);
        }

        ids.add(value);
      }

      function checkResource(
        value: string | undefined,
        path: (string | number)[],
      ) {
        if (value !== undefined && !resourceIds.has(value)) {
          issue(path, `Unknown resource reference: ${value}`);
        }
      }

      function checkTiming(
        start: number,
        length: number,
        available: number,
        path: (string | number)[],
      ) {
        if (start + length > available) {
          issue(path, "Element extends beyond its parent duration.");
        }
      }

      checkId(production.id, ["id"]);

      production.resources.forEach((resource, index) => {
        checkId(resource.id, ["resources", index, "id"]);

        resourceIds.add(resource.id);
      });

      function checkVisual(
        visual: VisualElement,
        parentDuration: number,
        path: (string | number)[],
      ) {
        checkId(visual.id, [...path, "id"]);

        checkResource(visual.resourceRefId, [...path, "resourceRefId"]);

        checkTiming(
          visual.startFrame,
          visual.durationInFrames,
          parentDuration,
          path,
        );

        visual.children.forEach((child, index) => {
          checkVisual(child, visual.durationInFrames, [
            ...path,
            "children",
            index,
          ]);
        });
      }

      production.scenes.forEach((scene, sceneIndex) => {
        const path = ["scenes", sceneIndex];

        checkId(scene.id, [...path, "id"]);

        scene.visuals.forEach((visual, index) => {
          checkVisual(visual, scene.durationInFrames, [
            ...path,
            "visuals",
            index,
          ]);
        });

        scene.audio.forEach((audio, index) => {
          const audioPath = [...path, "audio", index];

          checkId(audio.id, [...audioPath, "id"]);

          checkTiming(
            audio.startFrame,
            audio.durationInFrames,
            scene.durationInFrames,
            audioPath,
          );

          if (audio.fadeInFrames + audio.fadeOutFrames > audio.durationInFrames) {
            issue(audioPath, "Audio fades exceed its duration.");
          }

          if (audio.source.type === "resource") {
            checkResource(audio.source.resourceRefId, [
              ...audioPath,
              "source",
              "resourceRefId",
            ]);
          }

          if (audio.source.type === "narration") {
            checkResource(audio.source.preparedResourceRefId, [
              ...audioPath,
              "source",
              "preparedResourceRefId",
            ]);
          }
        });

        scene.subtitles.forEach((track, trackIndex) => {
          const trackPath = [...path, "subtitles", trackIndex];

          checkId(track.id, [...trackPath, "id"]);

          track.cues.forEach((cue, cueIndex) => {
            const cuePath = [...trackPath, "cues", cueIndex];

            checkId(cue.id, [...cuePath, "id"]);

            checkTiming(
              cue.startFrame,
              cue.durationInFrames,
              scene.durationInFrames,
              cuePath,
            );
          });
        });
      });

      const totalFrames = production.scenes.reduce(
        (sum, scene) => sum + scene.durationInFrames,
        0,
      );

      if (!Number.isSafeInteger(totalFrames)) {
        issue(["scenes"], "Production duration exceeds safe integer range.");
      }

      for (const problem of validateInteraction(production)) issue(problem.path, problem.message);
    });

  return productionSchema;
}

export type ValidationIssue = {
  path: string;
  message: string;
};

export type ValidationResult =
  | {
      success: true;
      production: Production;
    }
  | {
      success: false;
      issues: ValidationIssue[];
    };

export function validateProduction(input: unknown): ValidationResult {
  const result = (productionSchema ??= createProductionSchema()).safeParse(input);

  if (!result.success) {
    return {
      success: false,

      issues: result.error.issues.map((issue) => ({
        path: issue.path.map(String).join("."),
        message: issue.message,
      })),
    };
  }

  return {
    success: true,
    production: result.data,
  };
}

export function parseProduction(source: string): ValidationResult {
  let input: unknown;

  try {
    input = JSON.parse(source);
  } catch (error) {
    return {
      success: false,

      issues: [
        {
          path: "",
          message: error instanceof Error ? error.message : "Invalid JSON.",
        },
      ],
    };
  }

  return validateProduction(input);
}
