import type { NeuroActionSchema } from "../neuro/types.ts";

export type ValidationResult =
  | { ok: true; args: Record<string, unknown> }
  | { ok: false; message: string };

interface PropertySchema {
  type?: "string" | "integer" | "number" | "boolean";
  enum?: readonly unknown[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
}

/**
 * Validates action arguments against the same JSON schema that was registered
 * with Neuro, so the schema is the single statement of what is accepted.
 *
 * Covers the flat subset the action schemas use: an object of scalar
 * properties with `type`, `enum`, numeric bounds, string length bounds,
 * `required` and `additionalProperties: false`. Strings are trimmed first.
 */
export function validateArgs(schema: NeuroActionSchema | undefined, raw: unknown): ValidationResult {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, message: "Action arguments must be a JSON object." };
  }
  const input = raw as Record<string, unknown>;
  if (!schema) {
    return { ok: true, args: {} };
  }

  const props = schema.properties as Record<string, PropertySchema>;
  const args: Record<string, unknown> = {};

  for (const key of Object.keys(input)) {
    if (!(key in props)) {
      if (schema.additionalProperties === false) {
        return {
          ok: false,
          message: `Unknown argument "${key}"; allowed: ${Object.keys(props).join(", ")}.`,
        };
      }
      continue;
    }
    const value = input[key];
    if (value === undefined || value === null) continue;
    const checked = checkProperty(key, props[key], value);
    if (!checked.ok) return checked;
    args[key] = checked.value;
  }

  for (const key of schema.required ?? []) {
    if (!(key in args)) {
      return { ok: false, message: `Missing required argument "${key}".` };
    }
  }
  return { ok: true, args };
}

function checkProperty(
  key: string,
  prop: PropertySchema,
  value: unknown,
): { ok: true; value: unknown } | { ok: false; message: string } {
  let v = value;
  switch (prop.type) {
    case "string":
      if (typeof v !== "string") return { ok: false, message: `${key} must be a string.` };
      v = v.trim();
      break;
    case "integer":
      if (typeof v !== "number" || !Number.isInteger(v)) {
        return { ok: false, message: `${key} must be an integer.` };
      }
      break;
    case "number":
      if (typeof v !== "number" || !Number.isFinite(v)) {
        return { ok: false, message: `${key} must be a number.` };
      }
      break;
    case "boolean":
      if (typeof v !== "boolean") return { ok: false, message: `${key} must be true or false.` };
      break;
    default:
      break;
  }

  if (prop.enum && !prop.enum.includes(v)) {
    return { ok: false, message: `${key} must be one of: ${prop.enum.join(", ")}.` };
  }
  if (typeof v === "number") {
    if (prop.minimum !== undefined && v < prop.minimum) {
      return { ok: false, message: `${key} must be at least ${prop.minimum}.` };
    }
    if (prop.maximum !== undefined && v > prop.maximum) {
      return { ok: false, message: `${key} must be at most ${prop.maximum}.` };
    }
  }
  if (typeof v === "string") {
    if (prop.minLength !== undefined && v.length < prop.minLength) {
      return { ok: false, message: `${key} must be at least ${prop.minLength} character(s).` };
    }
    if (prop.maxLength !== undefined && v.length > prop.maxLength) {
      return { ok: false, message: `${key} must be at most ${prop.maxLength} characters.` };
    }
  }
  return { ok: true, value: v };
}
