import { selectMasterFilterForPart } from "../../src/modules/master-filter/load-section.js";
import { getSection } from "../../src/modules/project/sections/registry.js";
import { extractionPlanFor } from "../../src/modules/project/sections/make-section.js";
import { schemaToGeminiJsonSchema } from "../../src/modules/project/llm/json-schema.js";
import {
  isGeminiSchemaConstraintError,
  normalizeGeminiError,
} from "../../src/modules/project/llm/gemini.provider.js";
import { userFacingStepError } from "../../src/modules/project/extraction/failure-message.js";

describe("selectMasterFilterForPart", () => {
  const content = [
    "# Contract",
    "## Shared",
    "Quote the source.",
    "## Part: header_parties_subject_term",
    "Header fields.",
    "## Part: rights_options",
    "Rights fields.",
  ].join("\n");

  test("returns shared plus the matching part", () => {
    const sliced = selectMasterFilterForPart(content, "rights_options");
    expect(sliced).toMatch(/Quote the source/);
    expect(sliced).toMatch(/Rights fields/);
    expect(sliced).not.toMatch(/Header fields/);
  });

  test("leaves unsplit filters unchanged", () => {
    expect(selectMasterFilterForPart("plain filter", "rights_options")).toBe(
      "plain filter"
    );
  });

  test("joins several part slices for a combined Claude call", () => {
    const sliced = selectMasterFilterForPart(content, [
      "header_parties_subject_term",
      "rights_options",
    ]);
    expect(sliced).toMatch(/Quote the source/);
    expect(sliced).toMatch(/Header fields/);
    expect(sliced).toMatch(/Rights fields/);
  });
});

describe("contract extraction schema", () => {
  test("each part stays small and drops uuid/minimum constraints", () => {
    const section = getSection("contract");
    expect(section.extractionParts ?? section.fieldTree.extractionParts).toHaveLength(7);
    expect(section.extractionPartCount).toBe(7);
    expect(extractionPlanFor(section, "gemini").partCount).toBe(7);
    expect(extractionPlanFor(section, "claude").partCount).toBe(2);

    for (const schema of section.extractionSchemas) {
      const json = schemaToGeminiJsonSchema(schema);
      const text = JSON.stringify(json);
      expect(text).not.toMatch(/"format":"uuid"/);
      const fields = json.properties.records.items.properties.fields;
      const keys = Object.keys(fields.properties);
      expect(keys.length).toBeLessThanOrEqual(24);
      for (const key of fields.required ?? []) {
        expect(fields.properties[key]).toBeDefined();
      }
    }
  });

  test("quantity fields named minimum and maximum stay in the Gemini schema", () => {
    const section = getSection("contract");
    const json = schemaToGeminiJsonSchema(section.extractionSchemas[2]);
    const fields = json.properties.records.items.properties.fields;
    expect(fields.properties.minimum).toBeDefined();
    expect(fields.properties.maximum).toBeDefined();
    expect(fields.required).toEqual(expect.arrayContaining(["minimum", "maximum"]));
  });
});

describe("schema constraint errors", () => {
  test("too-many-states is fatal and readable", () => {
    const raw = new Error(
      "400 Bad Request: schema produces a constraint that has too many states"
    );
    expect(isGeminiSchemaConstraintError(raw)).toBe(true);
    const normalized = normalizeGeminiError(raw);
    expect(normalized.code).toBe("SCHEMA_CONSTRAINT");
    expect(userFacingStepError(normalized.message)).toMatch(/rejected by the model/);
  });

  test("undefined required property is a schema rejection", () => {
    const raw = new Error(
      "400 Bad Request response_schema.properties[records].items.properties[fields].required[6]: property is not defined"
    );
    expect(isGeminiSchemaConstraintError(raw)).toBe(true);
    expect(normalizeGeminiError(raw).code).toBe("SCHEMA_CONSTRAINT");
  });
});
