import { z } from "zod";
import { READING_ORDER } from "../sections/field-tree/types.js";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const triageSchema = z.object({
  detectedType: z.string().nullable(),
  documentDate: z.string().nullable(),
  signed: z.boolean().nullable(),
  relatedContractRecordId: z.string().uuid().nullable(),
  relevantSections: z
    .array(z.string())
    .default([])
    .transform((arr) => arr.filter((k) => READING_ORDER.includes(k))),
});

function uuidOrNull(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return UUID_RE.test(trimmed) ? trimmed : null;
}

function asBoolean(value) {
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return null;
}

/**
 * Map Haiku alias keys onto the triage schema.
 * @param {unknown} raw
 */
export function normalizeTriagePayload(raw) {
  if (!raw || typeof raw !== "object") {
    return {
      detectedType: null,
      documentDate: null,
      signed: null,
      relatedContractRecordId: null,
      relevantSections: [],
    };
  }

  const relevant = raw.relevantSections ?? raw.relevantSectionKeys ?? [];
  const related = raw.relatedContractRecordId ?? raw.relatedContractRef ?? null;

  return {
    detectedType: raw.detectedType ?? null,
    documentDate:
      typeof raw.documentDate === "string" && raw.documentDate.trim()
        ? raw.documentDate
        : null,
    signed: asBoolean(raw.signed),
    relatedContractRecordId: uuidOrNull(related),
    relevantSections: Array.isArray(relevant) ? relevant : [],
  };
}

/**
 * Parse triage JSON. A bad related-id or alias key must not discard CONTRACT.
 * @param {unknown} raw
 * @param {{ documentType?: string | null }} [document]
 */
export function readTriageResult(raw, document = {}) {
  const normalized = normalizeTriagePayload(raw);
  const parsed = triageSchema.safeParse(normalized);
  if (parsed.success) return parsed.data;

  return {
    detectedType: normalized.detectedType ?? document.documentType ?? null,
    documentDate: normalized.documentDate,
    signed: normalized.signed,
    relatedContractRecordId: normalized.relatedContractRecordId,
    relevantSections: normalized.relevantSections.filter((key) =>
      READING_ORDER.includes(key)
    ),
  };
}