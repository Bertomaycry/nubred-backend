import { z } from "zod";
import {
  countClaudeSchemaLimits,
  schemaToClaudeJsonSchema,
  schemaToGeminiJsonSchema,
} from "../../src/modules/project/llm/json-schema.js";
import { getSection, getExtractorSections } from "../../src/modules/project/sections/registry.js";
import {
  readTriageResult,
} from "../../src/modules/project/extraction/triage-schema.js";
import {
  contractOnlyDecision,
  isContractDocument,
} from "../../src/modules/project/extraction/plan-run.js";
import {
  coerceExtractionOutput,
  completeExtractionFields,
} from "../../src/modules/project/extraction/coerce-output.js";
import { resolveParentRecordId } from "../../src/modules/project/extraction/merge.js";
import { composeTriagePrompt } from "../../src/modules/project/prompt/compose.js";
import { READING_ORDER } from "../../src/modules/project/sections/field-tree/types.js";
import {
  assertHaikuModel,
  isClaudeSchemaError,
  normalizeClaudeError,
} from "../../src/modules/project/llm/claude.provider.js";
import { userFacingStepError } from "../../src/modules/project/extraction/failure-message.js";
import { relevantKeysForPlanning } from "../../src/modules/project/extraction/plan-run.js";
import { walkFields } from "../../src/modules/project/sections/field-tree/traverse.js";

const triageResponseSchema = z.object({
  detectedType: z.string().nullable(),
  documentDate: z.string().nullable(),
  signed: z.boolean().nullable(),
  relatedContractRecordId: z.string().uuid().nullable(),
  relevantSections: z.array(z.string()),
});

function assertClaudeObjectRules(node) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) assertClaudeObjectRules(item);
    return;
  }
  if (node.properties) {
    expect(node.additionalProperties).toBe(false);
    expect(node.required).toEqual(Object.keys(node.properties));
  }
  for (const value of Object.values(node)) assertClaudeObjectRules(value);
}

describe("Claude JSON schema", () => {
  test("keeps additionalProperties false and slims extract cells", () => {
    const json = schemaToClaudeJsonSchema(getSection("genotype").schema);
    assertClaudeObjectRules(json);
    const fields = json.properties.records.items.properties.fields;
    expect(fields.type).toBe("array");
    expect(fields.items.properties.key.enum).toEqual(
      expect.arrayContaining(["species_name", "latin_name", "existing_genotype", "type"])
    );
    expect(fields.items.properties.value).toEqual({ type: "string" });
    expect(fields.items.properties.quote).toEqual({
      type: "string",
      description: "Verbatim excerpt, 200 characters maximum.",
    });
    expect(fields.items.properties.page).toEqual({ type: "integer" });
    expect(json.properties.records.items.properties.ref).toEqual({
      type: "string",
      description: "Existing record id, or null for NEW.",
    });
  });

  test("large extract parts use one shared fields array", () => {
    for (const key of ["contract", "ip_right", "protocol"]) {
      const section = getSection(key);
      for (const schema of [...section.extractionSchemas, ...(section.claudeExtractionSchemas ?? [])]) {
        const json = schemaToClaudeJsonSchema(schema);
        const fields = json.properties.records.items.properties.fields;
        expect(fields.type).toBe("array");
        expect(fields.items.properties.key).toBeDefined();
        expect(JSON.stringify(json).length).toBeLessThan(8000);
      }
    }
  });

  test("Gemini converter still drops additionalProperties", () => {
    const json = schemaToGeminiJsonSchema(getSection("genotype").schema);
    expect(json.additionalProperties).toBeUndefined();
  });

  test("triage schema stays within Haiku union limits", () => {
    const json = schemaToClaudeJsonSchema(triageResponseSchema);
    assertClaudeObjectRules(json);
    const stats = countClaudeSchemaLimits(json);
    expect(stats.unions).toBeLessThanOrEqual(16);
    expect(stats.optionals).toBeLessThanOrEqual(24);
  });

  test("every extract schema stays within Haiku limits", () => {
    for (const section of getExtractorSections()) {
      for (const schema of [...section.extractionSchemas, ...(section.claudeExtractionSchemas ?? [])]) {
        const json = schemaToClaudeJsonSchema(schema);
        assertClaudeObjectRules(json);
        const stats = countClaudeSchemaLimits(json);
        expect(stats.unions).toBeLessThanOrEqual(16);
        expect(stats.optionals).toBeLessThanOrEqual(24);
      }
    }
  });
});

describe("triage payload recovery", () => {
  const haikuPayload = {
    detectedType: "CONTRACT",
    documentDate: null,
    documentDateStatus: "not_found",
    signed: false,
    relatedContractRef: null,
    relevantSectionKeys: ["parties", "recitals", "definitions"],
  };

  test("alias keys keep CONTRACT and drop clause names", () => {
    const data = readTriageResult(haikuPayload, { documentType: "OTHER" });
    expect(data.detectedType).toBe("CONTRACT");
    expect(data.signed).toBe(false);
    expect(data.relatedContractRecordId).toBeNull();
    expect(data.relevantSections).toEqual([]);
  });

  test("recovered CONTRACT is not skipped", () => {
    const data = readTriageResult(haikuPayload, { documentType: "OTHER" });
    const document = {
      detectedType: data.detectedType,
      documentType: "OTHER",
      triagedAt: new Date(),
    };
    expect(isContractDocument(document)).toBe(true);
    expect(contractOnlyDecision({ contractOnly: true }, document)).toBe("run");
  });

  test("triage prompt lists allowed section keys", () => {
    const prompt = composeTriagePrompt({});
    for (const key of READING_ORDER) {
      expect(prompt.content).toContain(key);
    }
    expect(prompt.content).toContain("relevantSections");
    expect(prompt.content).toContain("relatedContractRecordId");
  });
});

describe("coerceExtractionOutput", () => {
  test("normalizes Haiku enum case and empty refs", () => {
    const coerced = coerceExtractionOutput({
      records: [
        {
          ref: "",
          group_path: "genotype",
          parent_record_ref: "",
          fields: {
            type: {
              value: "Subject",
              status: "Found",
              quote: "WA 38",
              page: 1,
            },
          },
        },
      ],
    });
    expect(coerced.records[0].ref).toBeNull();
    expect(coerced.records[0].parent_record_ref).toBeNull();
    expect(coerced.records[0].fields.type.status).toBe("found");
  });

  test("turns a Claude fields array into the Zod object map", () => {
    const section = getSection("genotype");
    const fieldKeys = [
      ...new Set(
        walkFields(section.fieldTree.children, { includeDerived: false }).map((field) => field.key)
      ),
    ];
    const coerced = completeExtractionFields(
      coerceExtractionOutput({
        records: [
          {
            ref: "null",
            group_path: "genotype",
            parent_record_ref: "root",
            fields: [
              {
                key: "type",
                value: "Subject",
                status: "Found",
                quote: "WA 38",
                page: 1,
              },
            ],
          },
        ],
      }),
      fieldKeys
    );
    expect(coerced.records[0].ref).toBeNull();
    expect(coerced.records[0].parent_record_ref).toBeNull();
    expect(coerced.records[0].fields.type.status).toBe("found");
    expect(section.schema.safeParse(coerced).success).toBe(true);
  });

  test("caps quotes at 200 characters", () => {
    const coerced = coerceExtractionOutput({
      records: [
        {
          ref: null,
          group_path: "genotype",
          parent_record_ref: null,
          fields: {
            type: {
              value: "Subject",
              status: "found",
              quote: `${"word ".repeat(80)}end`,
              page: 1,
            },
          },
        },
      ],
    });
    expect(coerced.records[0].fields.type.quote.length).toBeLessThanOrEqual(200);
  });
});

describe("Haiku-only Claude models", () => {
  test("refuses opus and sonnet", () => {
    expect(() => assertHaikuModel("claude-haiku-5-5")).not.toThrow();
    expect(() => assertHaikuModel("claude-opus-5-5")).toThrow(/Haiku/);
    expect(() => assertHaikuModel("claude-sonnet-5-5")).toThrow(/Haiku/);
  });
});

describe("parent ref resolution", () => {
  const companyId = "11111111-1111-4111-8111-111111111111";

  test("placeholder parents become null and temp refs resolve", () => {
    const byId = new Map([[companyId, { id: companyId, groupPath: "company" }]]);
    const tempToId = new Map([["new-nnii", companyId]]);
    const batchParentsByPath = new Map([["company", companyId]]);

    expect(
      resolveParentRecordId({
        parentRef: "null",
        groupPath: "company",
        byId,
        tempToId,
        batchParentsByPath,
      })
    ).toBeNull();
    expect(
      resolveParentRecordId({
        parentRef: "new-nnii",
        groupPath: "company.supply_chain_links",
        byId,
        tempToId,
        batchParentsByPath,
      })
    ).toBe(companyId);
    expect(
      resolveParentRecordId({
        parentRef: "root",
        groupPath: "company.supply_chain_links",
        byId,
        tempToId,
        batchParentsByPath,
      })
    ).toBe(companyId);
  });
});

describe("grammar and planning", () => {
  test("compiled grammar errors are schema failures", () => {
    const raw = new Error(
      "400 The compiled grammar is too large, which would cause performance issues."
    );
    expect(isClaudeSchemaError(raw)).toBe(true);
    expect(normalizeClaudeError(raw).code).toBe("SCHEMA_CONSTRAINT");
    expect(userFacingStepError(raw.message)).toMatch(/rejected by the model/);
  });

  test("a partial triage list still plans every enabled section", () => {
    expect(
      relevantKeysForPlanning({
        detectedType: "CONTRACT",
        relevantSections: ["contract", "genotype", "ip_right", "supply_chain"],
      })
    ).toEqual([]);
  });
});
