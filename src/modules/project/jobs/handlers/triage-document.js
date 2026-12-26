import { z } from "zod";
import { loadTenantContext } from "../../../../lib/tenant-context.js";
import { ensureProvider } from "../../llm/provider.js";
import { composeTriagePrompt } from "../../prompt/compose.js";
import { readTriageResult } from "../../extraction/triage-schema.js";
import { modelForStep } from "../../llm/section-cache.js";
import { recordEvalCall } from "../../llm/eval-hook.js";
import { recordBillableCall } from "../../llm/usage.js";
import { normalizeDocumentKind } from "../../storage/allowed.js";

const TRIAGE_FIRST_PAGES = 4;
const TRIAGE_LAST_PAGES = 2;

/**
 * First pages for type/date, last pages for the signature block.
 * Short documents are sent whole. Overlap is dropped.
 * @param {{ pageNumber: number, text?: string | null }[]} pages
 */
export function triagePages(pages) {
  const ordered = [...(pages ?? [])].sort((a, b) => a.pageNumber - b.pageNumber);
  if (ordered.length <= TRIAGE_FIRST_PAGES + TRIAGE_LAST_PAGES) return ordered;
  const first = ordered.slice(0, TRIAGE_FIRST_PAGES);
  const last = ordered.slice(-TRIAGE_LAST_PAGES);
  const seen = new Set(first.map((page) => page.pageNumber));
  return [...first, ...last.filter((page) => !seen.has(page.pageNumber))];
}

const triageResponseSchema = z.object({
  detectedType: z.string().nullable(),
  documentDate: z.string().nullable(),
  signed: z.boolean().nullable(),
  relatedContractRecordId: z.string().uuid().nullable(),
  relevantSections: z.array(z.string()),
});

/**
 * @param {{ tenantId: string, payload: { documentId?: string } }} job
 */
export async function handleTriageDocument(job) {
  const documentId = job.payload?.documentId;
  if (!documentId) throw new Error("TRIAGE_DOCUMENT payload missing documentId.");

  const { db } = await loadTenantContext(job.tenantId);
  const document = await db.document.findUnique({
    where: { id: documentId },
    include: { pages: { orderBy: { pageNumber: "asc" } } },
  });
  if (!document || document.status !== "READY") return;
  if (document.triagedAt) return;

  const prompt = composeTriagePrompt({});
  const pages = triagePages(document.pages);
  const userContent = [
    `Triage document: ${document.originalFilename}`,
    pages.map((p) => `\n[page ${p.pageNumber}]\n${p.text}`).join("\n"),
  ].join("\n");

  const provider = await ensureProvider();
  const modelId = modelForStep("triage");
  const started = Date.now();
  let result;
  try {
    result = await provider.extract({
      systemPrompt: prompt.content,
      promptHash: prompt.hash,
      userContent,
      schema: triageResponseSchema,
      modelId,
    });
  } catch (err) {
    const meta = err.eval ?? {};
    await recordEvalCall({
      runId: `triage:${document.id}`,
      stepId: null,
      projectId: document.projectId,
      tenantId: job.tenantId,
      kind: "triage",
      sectionKey: "triage",
      partIndex: null,
      documentName: document.originalFilename,
      modelId: meta.modelId ?? modelId,
      durationMs: Date.now() - started,
      inputTokens: meta.usage?.inputTokens ?? 0,
      outputTokens: meta.usage?.outputTokens ?? 0,
      cacheReadTokens: meta.usage?.cachedInputTokens ?? 0,
      cacheWriteTokens: meta.usage?.cacheCreationTokens ?? 0,
      finishReason: meta.finishReason ?? null,
      promptHash: prompt.hash,
      promptContent: prompt.content,
      upstream: null,
      rawOutput: meta.rawText ?? null,
      recordsReturned: 0,
      fieldsSaved: 0,
      error: err.message,
      status: "FAILED",
    });
    throw err;
  }

  const savedFields = result.data && typeof result.data === "object"
    ? Object.values(result.data).filter((value) => {
        if (value == null || value === "") return false;
        if (Array.isArray(value) && value.length === 0) return false;
        return true;
      }).length
    : 0;
  await recordEvalCall({
    runId: `triage:${document.id}`,
    stepId: null,
    projectId: document.projectId,
    tenantId: job.tenantId,
    kind: "triage",
    sectionKey: "triage",
    partIndex: null,
    documentName: document.originalFilename,
    modelId: result.modelId,
    durationMs: Date.now() - started,
    inputTokens: result.usage?.inputTokens ?? 0,
    outputTokens: result.usage?.outputTokens ?? 0,
    cacheReadTokens: result.usage?.cachedInputTokens ?? 0,
    cacheWriteTokens: result.usage?.cacheCreationTokens ?? 0,
    finishReason: result.finishReason ?? null,
    promptHash: prompt.hash,
    promptContent: prompt.content,
    upstream: null,
    rawOutput: result.rawText ?? null,
    recordsReturned: 0,
    fieldsSaved: savedFields,
    error: null,
    status: "SUCCEEDED",
  });

  await recordBillableCall({
    tenantId: job.tenantId,
    tenantUserId: job.payload?.tenantUserId,
    moduleId: "document_triage",
    promptTokens: result.usage?.inputTokens,
    completionTokens: result.usage?.outputTokens,
    requestId: `triage:${document.id}:${job.attempts ?? 0}`,
  });

  const data = readTriageResult(result.data, document);
  data.detectedType =
    normalizeDocumentKind(data.detectedType) ||
    normalizeDocumentKind(document.documentType) ||
    "OTHER";

  await db.document.update({
    where: { id: documentId },
    data: {
      detectedType: data.detectedType,
      documentDate: data.documentDate,
      signed: data.signed,
      relatedContractRecordId: data.relatedContractRecordId,
      relevantSections: data.relevantSections,
      triagedAt: new Date(),
    },
  });
}

export async function onTriageDocumentDead(job, errorMessage) {
  const documentId = job.payload?.documentId;
  if (!documentId) return;
  const { db } = await loadTenantContext(job.tenantId);
  await db.document.update({
    where: { id: documentId },
    data: {
      failureReason: errorMessage?.slice(0, 2000) ?? "Triage failed.",
    },
  });
}
