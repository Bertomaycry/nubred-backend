import { buildExtractionZodSchema, toDefinitionTree } from "./field-tree/index.js";
import { genericSectionRules } from "./_shared/generic.rules.js";
import { providerName } from "../llm/provider.js";

/**
 * @param {{
 *   key: string,
 *   label: string,
 *   order: number,
 *   kind: 'extractor'|'deriver'|'hybrid',
 *   enabled?: boolean,
 *   fieldTree: import("./field-tree/types.js").SectionFieldTree,
 *   rules?: object,
 *   perDocument?: boolean,
 *   contractOnly?: boolean,
 * }} params
 */
export function makeSectionDefinition(params) {
  const {
    key,
    label,
    order,
    kind,
    enabled = true,
    fieldTree,
    rules = genericSectionRules,
    perDocument = true,
    contractOnly = false,
  } = params;

  const hasParts = Boolean(fieldTree.extractionParts?.length);
  const partCount = hasParts ? fieldTree.extractionParts.length : 1;
  const schemas = [];
  for (let i = 0; i < partCount; i++) {
    schemas.push(buildExtractionZodSchema(fieldTree, hasParts ? { partIndex: i } : {}));
  }
  const claudeParts = fieldTree.claudeExtractionParts ?? [];
  const claudeExtractionSchemas = claudeParts.map((part) =>
    buildExtractionZodSchema(fieldTree, { nodes: part.nodes })
  );

  return {
    key,
    label,
    order,
    kind,
    enabled,
    fieldTree,
    definition: toDefinitionTree(fieldTree.children),
    schema: schemas[0],
    extractionSchemas: schemas,
    claudeExtractionSchemas,
    extractionPartCount: partCount,
    rules,
    promptDir: null,
    perDocument,
    contractOnly,
    contextFields: fieldTree.contextFields ?? [],
  };
}

/**
 * Gemini keeps the schema-limit split. Claude uses the coarser parts when present.
 * @param {ReturnType<typeof makeSectionDefinition>} section
 * @param {string} [provider]
 */
export function extractionPlanFor(section, provider = providerName()) {
  const useClaudeParts =
    provider !== "gemini" && Boolean(section.fieldTree.claudeExtractionParts?.length);
  const parts = useClaudeParts
    ? section.fieldTree.claudeExtractionParts
    : (section.fieldTree.extractionParts ?? []);
  const schemas = useClaudeParts
    ? section.claudeExtractionSchemas
    : section.extractionSchemas;
  return {
    parts,
    schemas,
    partCount: parts.length || 1,
  };
}