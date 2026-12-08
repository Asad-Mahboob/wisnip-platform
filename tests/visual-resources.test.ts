import "../app/runtime/visual/typescript-transpiler";
import { describe, expect, it } from "vitest";

import {
  createResource,
  createResourceParameter,
  ResourceRegistry,
  prepareResources,
} from "../app/resources";

import { createProduction, createVisual } from "../app/production";

import { ProductionRuntime } from "../app/runtime/production-runtime";

import { compileVisualResources } from "../app/runtime/visual/resource-compiler";

import { buildRenderRequest } from "../app/runtime/visual/frame-builder";

import { VisualTransport } from "../app/runtime/visual/transport";

import type { VisualRuntimeMessage } from "../app/runtime/visual/types";

import type { Resource } from "../app/resources";

async function fixture() {
  const rig = createResource(
    "Humanoid Rig",

    "module",

    {
      type: "data",

      data: {
        joints: 16,
      },
    },
  );

  const character = createResource(
    "Ari",

    "character",

    {
      type: "code",

      entryPoint: "default",

      code: {
        language: "jsx",

        source: `
          import React from "react";
          import rig from "@wisnip/dependency/rig";

          export default function Ari() {
            return <div>{rig.joints}</div>;
          }
        `,
      },
    },
  );

  character.dependencies = [
    {
      resourceId: rig.id,

      revisionId: rig.revisionId,

      alias: "rig",
    },
  ];

  character.parameters = [
    createResourceParameter(
      "position",

      "vector3",

      [0, 0, 0],
    ),
  ];

  const production = createProduction();

  production.resources = [
    {
      id: "ari-one",

      resourceId: character.id,

      revisionId: character.revisionId,

      parameters: {
        position: [-2, 0, 0],
      },
    },

    {
      id: "ari-two",

      resourceId: character.id,

      revisionId: character.revisionId,

      parameters: {
        position: [2, 0, 0],
      },
    },
  ];

  production.scenes[0].visuals = [
    {
      ...createVisual("First character"),

      resourceRefId: "ari-one",
    },

    {
      ...createVisual("Second character"),

      resourceRefId: "ari-two",
    },
  ];

  const resources: Resource[] = [rig, character];

  const registry = new ResourceRegistry(async (identity) => {
    const resource = resources.find(
      (item) =>
        item.id === identity.resourceId &&
        item.revisionId === identity.revisionId,
    );

    if (!resource) {
      throw new Error("Resource not found.");
    }

    return resource;
  });

  const prepared = await prepareResources(
    production,

    registry,
  );

  return {
    production,

    prepared,

    registry,
  };
}

describe("Executable visual resources", () => {
  it("compiles shared resource definitions once", async () => {
    const { prepared } = await fixture();

    const compiled = compileVisualResources(prepared);

    expect(compiled.modules).toHaveLength(2);

    expect(compiled.references.size).toBe(2);

    expect(compiled.references.get("ari-one")?.moduleId).toBe(
      compiled.references.get("ari-two")?.moduleId,
    );
  });

  it("creates production import aliases", async () => {
    const { prepared } = await fixture();

    const compiled = compileVisualResources(prepared);

    expect(compiled.imports["@wisnip/resource/ari-one"]).toBeDefined();

    expect(compiled.imports["@wisnip/resource/ari-two"]).toBeDefined();
  });

  it("creates scoped dependency imports", async () => {
    const { prepared } = await fixture();

    const compiled = compileVisualResources(prepared);

    const characterModule = compiled.modules.find(
      (module) => module.imports["@wisnip/dependency/rig"],
    );

    expect(characterModule).toBeDefined();

    const dependencyId = characterModule?.imports["@wisnip/dependency/rig"];

    expect(compiled.modules.some((module) => module.id === dependencyId)).toBe(
      true,
    );
  });

  it("keeps instance parameters independent", async () => {
    const { prepared } = await fixture();

    const compiled = compileVisualResources(prepared);

    expect(compiled.references.get("ari-one")?.parameters.position).toEqual([
      -2, 0, 0,
    ]);

    expect(compiled.references.get("ari-two")?.parameters.position).toEqual([
      2, 0, 0,
    ]);
  });

  it("builds direct resource visuals", async () => {
    const {
      production,

      prepared,
    } = await fixture();

    const runtime = new ProductionRuntime(production);

    try {
      const compiled = compileVisualResources(prepared);

      const frame = buildRenderRequest(
        production,

        runtime.getSnapshot(),

        compiled,
      );

      expect(frame.visuals).toHaveLength(2);

      expect(frame.visuals[0].resourceModuleId).toBe(
        frame.visuals[1].resourceModuleId,
      );

      expect(frame.visuals[0].context.parameters?.position).toEqual([-2, 0, 0]);

      expect(frame.visuals[1].context.parameters?.position).toEqual([2, 0, 0]);
    } finally {
      runtime.dispose();
    }
  });

  it("rejects unprepared resource references", async () => {
    const { production } = await fixture();

    const runtime = new ProductionRuntime(production);

    try {
      expect(() =>
        buildRenderRequest(
          production,

          runtime.getSnapshot(),
        ),
      ).toThrow("is not prepared");
    } finally {
      runtime.dispose();
    }
  });

  it("registers resource code before rendering", async () => {
    const {
      production,

      prepared,
    } = await fixture();

    const runtime = new ProductionRuntime(production);

    const messages: VisualRuntimeMessage[] = [];

    const transport = new VisualTransport((message) => {
      messages.push(message);
    });

    try {
      const frame = buildRenderRequest(
        production,

        runtime.getSnapshot(),

        compileVisualResources(prepared),
      );

      transport.submit(frame);

      expect(messages[0].type).toBe("wisnip:register");

      expect(messages[1].type).toBe("wisnip:render");

      expect(transport.getMetrics().registeredModules).toBe(2);
    } finally {
      transport.dispose();

      runtime.dispose();
    }
  });

  it("does not retransmit registered resources", async () => {
    const {
      production,

      prepared,
    } = await fixture();

    const runtime = new ProductionRuntime(production);

    const messages: VisualRuntimeMessage[] = [];

    const transport = new VisualTransport((message) => {
      messages.push(message);
    });

    try {
      const compiled = compileVisualResources(prepared);

      const frame = buildRenderRequest(
        production,

        runtime.getSnapshot(),

        compiled,
      );

      transport.submit(frame);

      transport.acknowledge(1, 5);

      transport.submit(frame);

      expect(
        messages.filter((message) => message.type === "wisnip:register"),
      ).toHaveLength(1);
    } finally {
      transport.dispose();

      runtime.dispose();
    }
  });

  it("rejects modified immutable resource modules", async () => {
    const {
      production,

      prepared,
    } = await fixture();

    const runtime = new ProductionRuntime(production);

    const transport = new VisualTransport(() => {});

    try {
      const frame = buildRenderRequest(
        production,

        runtime.getSnapshot(),

        compileVisualResources(prepared),
      );

      transport.submit(frame);

      transport.acknowledge(1, 5);

      const changed = structuredClone(frame);

      if (changed.modules) {
        changed.modules[0].code += "\n// changed";
      }

      expect(() => transport.submit(changed)).toThrow(
        "changed without a new revision",
      );
    } finally {
      transport.dispose();

      runtime.dispose();
    }
  });
});
