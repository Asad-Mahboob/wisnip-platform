import type { JsonObject, JsonValue } from "../production";

import type { Resource, ResourceParameter } from "./types";

function validateParameter(
  parameter: ResourceParameter,
  value: JsonValue,
): void {
  const fail = (message: string): never => {
    throw new Error(`Parameter "${parameter.name}": ${message}`);
  };

  const constraints = parameter.constraints;

  switch (parameter.type) {
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        fail("Expected a finite number.");
        return;
      }

      if (typeof constraints.min === "number" && value < constraints.min) {
        fail(`Minimum value is ${constraints.min}.`);
      }

      if (typeof constraints.max === "number" && value > constraints.max) {
        fail(`Maximum value is ${constraints.max}.`);
      }

      if (constraints.integer === true && !Number.isInteger(value)) {
        fail("Expected an integer.");
      }

      break;
    }

    case "boolean": {
      if (typeof value !== "boolean") {
        fail("Expected a boolean.");
      }

      break;
    }

    case "string": {
      if (typeof value !== "string") {
        fail("Expected a string.");
        return;
      }

      if (
        typeof constraints.minLength === "number" &&
        value.length < constraints.minLength
      ) {
        fail("String is too short.");
      }

      if (
        typeof constraints.maxLength === "number" &&
        value.length > constraints.maxLength
      ) {
        fail("String is too long.");
      }

      break;
    }

    case "color": {
      if (
        typeof value !== "string" ||
        !/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(value)
      ) {
        fail("Expected a hexadecimal color.");
      }

      break;
    }

    case "vector2":
    case "vector3": {
      const length = parameter.type === "vector2" ? 2 : 3;

      if (
        !Array.isArray(value) ||
        value.length !== length ||
        !value.every(
          (item) => typeof item === "number" && Number.isFinite(item),
        )
      ) {
        fail(`Expected a vector containing ${length} numbers.`);
      }

      break;
    }

    case "json":
      break;

    default:
      fail("Unsupported parameter type.");
  }

  if (Array.isArray(constraints.options)) {
    const serialized = JSON.stringify(value);

    const allowed = constraints.options.some(
      (option) => JSON.stringify(option) === serialized,
    );

    if (!allowed) {
      fail("Value is not an allowed option.");
    }
  }
}

export function resolveResourceParameters(
  resource: Pick<Resource, "name" | "parameters">,

  overrides: JsonObject = {},
): JsonObject {
  const result: JsonObject = Object.create(null);

  const definitions = new Map(
    resource.parameters.map((parameter) => [parameter.name, parameter]),
  );

  for (const name of Object.keys(overrides)) {
    if (!definitions.has(name)) {
      throw new Error(
        `Unknown parameter "${name}" on resource "${resource.name}".`,
      );
    }
  }

  for (const parameter of resource.parameters) {
    const hasOverride = Object.prototype.hasOwnProperty.call(
      overrides,
      parameter.name,
    );

    const value = hasOverride
      ? overrides[parameter.name]
      : parameter.defaultValue;

    if (parameter.required && value === null) {
      throw new Error(`Required parameter "${parameter.name}" is missing.`);
    }

    validateParameter(parameter, value);

    result[parameter.name] = structuredClone(value);
  }

  return result;
}
