import { z } from "zod";

/**
 * Convert a Zod schema to a JSON Schema Gemini can consume as responseSchema.
 * Gemini rejects $ref; Zod 4 inlines reused subschemas when reused: "inline".
 *
 * @param {import("zod").ZodType} schema
 * @returns {object}
 */
export function schemaToGeminiJsonSchema(schema) {
  const json = z.toJSONSchema(schema, {
    target: "openapi-3.0",
    reused: "inline",
    unrepresentable: "any",
  });

  return stripUnsupported(json);
}

/**
 * Convert a Zod schema to JSON Schema Claude structured outputs can compile.
 * Haiku 5.5 requires additionalProperties: false, and extract cells are slimmed
 * so union/optional counts stay under the model limits.
 *
 * @param {import("zod").ZodType} schema
 * @returns {object}
 */
export function schemaToClaudeJsonSchema(schema) {
  const json = z.toJSONSchema(schema, {
    target: "draft-7",
    reused: "inline",
    unrepresentable: "any",
  });
  return toClaudeSchema(json);
}

/**
 * Count Haiku 5.5 structured-output pressure: unions and optional properties.
 * @param {unknown} node
 * @returns {{ unions: number, optionals: number }}
 */
export function countClaudeSchemaLimits(node) {
  const stats = { unions: 0, optionals: 0 };
  walkClaudeLimits(node, stats);
  return stats;
}

const DROP_SCHEMA_KEYS = new Set([
  "$schema",
  "$id",
  "$ref",
  "$defs",
  "definitions",
  "additionalProperties",
  "const",
  "id",
  "$anchor",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "format",
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
  "pattern",
]);

function stripUnsupported(node) {
  if (!node || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map(stripUnsupported);

  const out = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "properties" && value && typeof value === "object" && !Array.isArray(value)) {
      const properties = {};
      for (const [propName, propSchema] of Object.entries(value)) {
        properties[propName] = stripUnsupported(propSchema);
      }
      out.properties = properties;
      continue;
    }
    if (DROP_SCHEMA_KEYS.has(key)) continue;
    out[key] = stripUnsupported(value);
  }
  return out;
}

const CLAUDE_DROP_KEYS = new Set([
  "$schema",
  "$id",
  "$anchor",
  "id",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
  "pattern",
  "nullable",
]);

const FIELD_CELL_KEYS = ["value", "status", "quote", "page"];

function isFieldCell(node) {
  const properties = node?.properties;
  if (!properties || typeof properties !== "object") return false;
  return FIELD_CELL_KEYS.every((key) => key in properties);
}

function slimFieldCell(node) {
  const status = node?.properties?.status ?? {};
  return {
    type: "object",
    properties: {
      value: { type: "string" },
      status: {
        type: "string",
        enum: Array.isArray(status.enum)
          ? status.enum
          : ["found", "not_found", "not_applicable"],
      },
      quote: {
        type: "string",
        description: "Verbatim excerpt, 200 characters maximum.",
      },
      page: { type: "integer" },
    },
    required: [...FIELD_CELL_KEYS],
    additionalProperties: false,
  };
}

function fieldsArraySchema(node) {
  const keys = Object.keys(node?.properties ?? {});
  const sample = keys.length ? node.properties[keys[0]] : null;
  const cell = slimFieldCell(sample);
  return {
    type: "array",
    items: {
      type: "object",
      properties: {
        key: keys.length ? { type: "string", enum: keys } : { type: "string" },
        ...cell.properties,
      },
      required: ["key", ...FIELD_CELL_KEYS],
      additionalProperties: false,
    },
  };
}

function toClaudeSchema(node, propName) {
  if (!node || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map((item) => toClaudeSchema(item));

  if (propName === "fields" && node.properties && typeof node.properties === "object") {
    return fieldsArraySchema(node);
  }

  if (isFieldCell(node)) return slimFieldCell(node);

  if (
    (propName === "ref" || propName === "parent_record_ref") &&
    (node.anyOf || node.type === "string" || Array.isArray(node.type))
  ) {
    const slim = { type: "string" };
    if (typeof node.description === "string") slim.description = node.description;
    return slim;
  }

  const out = {};
  for (const [key, value] of Object.entries(node)) {
    if (CLAUDE_DROP_KEYS.has(key)) continue;
    if (key === "properties" && value && typeof value === "object" && !Array.isArray(value)) {
      const properties = {};
      for (const [childName, childSchema] of Object.entries(value)) {
        properties[childName] = toClaudeSchema(childSchema, childName);
      }
      out.properties = properties;
      continue;
    }
    out[key] = toClaudeSchema(value);
  }

  if (out.properties && typeof out.properties === "object") {
    out.type = out.type ?? "object";
    out.additionalProperties = false;
    out.required = Object.keys(out.properties);
  } else if (out.type === "object") {
    out.additionalProperties = false;
  }

  return out;
}

function walkClaudeLimits(node, stats) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) walkClaudeLimits(item, stats);
    return;
  }
  if (Array.isArray(node.anyOf) || Array.isArray(node.type)) stats.unions += 1;
  if (node.properties && typeof node.properties === "object") {
    const required = new Set(Array.isArray(node.required) ? node.required : []);
    for (const key of Object.keys(node.properties)) {
      if (!required.has(key)) stats.optionals += 1;
    }
  }
  for (const value of Object.values(node)) walkClaudeLimits(value, stats);
}
