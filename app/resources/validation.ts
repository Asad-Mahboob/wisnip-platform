import { modelOverridesSchema } from "./model-overrides";
import { resourceAuthoringSchema } from "./authoring";
import { z } from "zod";

import type { JsonValue } from "../production";

import { RESOURCE_KINDS } from "./types";

import type { Resource } from "./types";

// Schemas are built on first use: constructing them costs measurable main-thread
// time, and public playback validates in a worker instead (production-validation.ts).
let resourceSchema: ReturnType<typeof createResourceSchema> | undefined;

function createResourceSchema() {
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

  const jsonObject = z.record(z.string(), jsonValue);

  const identifier = z.string().min(1);

  const codeModule = z.strictObject({
    language: z.enum(["javascript", "typescript", "jsx", "tsx"]),

    source: z.string().min(1),

    compiled: z.strictObject({ hash: z.string().max(64), code: z.string() }).optional(),
  });

  const dependencySchema = z.strictObject({
    resourceId: identifier,

    revisionId: identifier,

    alias: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
  });

  const parameterSchema = z.strictObject({
    name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),

    label: z.string().min(1),

    description: z.string(),

    type: z.enum([
      "number",
      "boolean",
      "string",
      "color",
      "vector2",
      "vector3",
      "json",
    ]),

    defaultValue: jsonValue,

    required: z.boolean(),

    constraints: jsonObject,
  });

  const sourceSchema = z.discriminatedUnion("type", [
    z.strictObject({
      type: z.literal("code"),

      code: codeModule,

      entryPoint: identifier,
    }),

    z.strictObject({
      type: z.literal("asset"),

      bucket: identifier,

      path: z
        .string()
        .min(1)
        .refine(
          (path) =>
            !path.startsWith("/") &&
            !/[\x00-\x1f\x7f]|%(?:00|2e|2f|5c)/i.test(path) &&
            !path.includes("\\") &&
            path
              .split("/")
              .every((part) => part !== "" && part !== "." && part !== ".."),
          "Invalid asset path.",
        ),

      mimeType: identifier,

      byteSize: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),

      checksum: z
        .string()
        .regex(/^[a-fA-F0-9]{64}$/)
        .nullable(),
    }),

    z.strictObject({
      type: z.literal("data"),

      data: jsonObject,
    }),
  ]);

  function matchesParameterType(type: string, value: JsonValue): boolean {
    switch (type) {
      case "number":
        return typeof value === "number" && Number.isFinite(value);

      case "boolean":
        return typeof value === "boolean";

      case "string":
        return typeof value === "string";

      case "color":
        return (
          typeof value === "string" &&
          /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(value)
        );

      case "vector2":
      case "vector3": {
        const size = type === "vector2" ? 2 : 3;

        return (
          Array.isArray(value) &&
          value.length === size &&
          value.every((item) => typeof item === "number" && Number.isFinite(item))
        );
      }

      case "json":
        return true;

      default:
        return false;
    }
  }

  const resourceSchema = z
    .strictObject({
      format: z.literal("wisnip-resource"),

      version: z.literal(1),

      id: identifier,

      revisionId: identifier,

      name: z.string().trim().min(1),

      description: z.string(),

      kind: z.enum(RESOURCE_KINDS),

      target: z.enum(["visual", "audio", "shared"]),

      source: sourceSchema,

      parameters: z.array(parameterSchema),

      dependencies: z.array(dependencySchema),

      tags: z.array(z.string()),

      metadata: jsonObject,
      authoring: resourceAuthoringSchema.optional(),
      modelOverrides: modelOverridesSchema.optional(),

      createdAt: z.iso.datetime(),
    })
    .superRefine((resource, ctx) => {
      if (resource.authoring && (resource.target === "audio" || resource.source.type !== "data")) {
        ctx.addIssue({ code: "custom", path: ["authoring"], message: "Structured components require a visual or shared data resource." });
      }
      if (resource.modelOverrides && (resource.source.type !== "asset" || resource.source.mimeType !== "model/gltf-binary")) {
        ctx.addIssue({ code: "custom", path: ["modelOverrides"], message: "Node overrides require a GLB asset." });
      }
      const parameterNames = new Set<string>();

      resource.parameters.forEach((parameter, index) => {
        if (parameterNames.has(parameter.name)) {
          ctx.addIssue({
            code: "custom",

            path: ["parameters", index, "name"],

            message: "Duplicate parameter name.",
          });
        }

        parameterNames.add(parameter.name);

        if (!matchesParameterType(parameter.type, parameter.defaultValue)) {
          ctx.addIssue({
            code: "custom",

            path: ["parameters", index, "defaultValue"],

            message: "Default value does not match parameter type.",
          });
        }
      });

      const aliases = new Set<string>();

      resource.dependencies.forEach((dependency, index) => {
        if (aliases.has(dependency.alias)) {
          ctx.addIssue({
            code: "custom",

            path: ["dependencies", index, "alias"],

            message: "Duplicate dependency alias.",
          });
        }

        aliases.add(dependency.alias);

        if (
          dependency.resourceId === resource.id &&
          dependency.revisionId === resource.revisionId
        ) {
          ctx.addIssue({
            code: "custom",

            path: ["dependencies", index],

            message: "A resource cannot depend on itself.",
          });
        }
      });

      if (resource.kind === "audio" && resource.target === "visual") {
        ctx.addIssue({
          code: "custom",

          path: ["target"],

          message: "Audio resources cannot have a visual-only target.",
        });
      }
    });

  return resourceSchema;
}

export type ResourceValidationIssue = {
  path: string;

  message: string;
};

export type ResourceValidationResult =
  | {
      success: true;

      resource: Resource;
    }
  | {
      success: false;

      issues: ResourceValidationIssue[];
    };

export function validateResource(input: unknown): ResourceValidationResult {
  const result = (resourceSchema ??= createResourceSchema()).safeParse(input);

  if (!result.success) {
    return {
      success: false,

      issues: result.error.issues.map((issue) => ({
        path: issue.path.join("."),

        message: issue.message,
      })),
    };
  }

  return {
    success: true,

    resource: result.data,
  };
}

export function parseResource(source: string): ResourceValidationResult {
  try {
    return validateResource(JSON.parse(source));
  } catch (error) {
    return {
      success: false,

      issues: [
        {
          path: "",

          message:
            error instanceof Error ? error.message : "Invalid resource JSON.",
        },
      ],
    };
  }
}
