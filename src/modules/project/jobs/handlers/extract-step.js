import { loadTenantContext } from "../../../../lib/tenant-context.js";
import {
  loadMasterFiltersForSection,
  selectMasterFilterForPart,
} from "../../../master-filter/load-section.js";
import { loadEnabledModules } from "../../../../middlewares/tenant.middleware.js";
import { getUserFilterContent } from "../../filter/project-section-filter.js";
import {
  composeExtractionPrompt,
  composeSharedExtractionRules,
} from "../../prompt/compose.js";
import { modelForSection } from "../../llm/section-cache.js";
import { providerName } from "../../llm/provider.js";
import { recordEvalCall } from "../../llm/eval-hook.js";
import { recordBillableCall } from "../../llm/usage.js";
import { ensureProvider } from "../../llm/provider.js";
import { getSection } from "../../sections/registry.js";
import { extractionPlanFor } from "../../sections/make-section.js";
import {
  buildExistingRecordContext,
  buildUpstreamContext,
} from "../../extraction/upstream-context.js";
import { mergeExtractionIntoStore } from "../../extraction/merge.js";
import { contractOnlyDecision } from "../../extraction/plan-run.js";
import { advanceExtractionRun } from "../../extraction/chain.js";
import {
  MODEL_UNAVAILABLE_MESSAGE,
  UPSTREAM_FAILED_SKIP_REASON,
  userFacingStepError,
} from "../../extraction/failure-message.js";
import { enabledSectionKeys } from "../../access/section-modules.js";
import { cascadeRootKey } from "../../sections/dependents.js";
import {
  ensureSectionState,
} from "../../field-store/repository.js";
import { walkFields } from "../../sections/field-tree/traverse.js";
import {
  coerceExtractionOutput,
  completeExtractionFields,
} from "../../extraction/coerce-output.js";

function countFoundFields(data) {
  const records = Array.isArray(data?.records) ? data.records : [];
  let fieldsSaved = 0;
  for (const record of records) {
    for (const cell of Object.values(record?.fields ?? {})) {
      if (cell && typeof cell === "object" && cell.status === "found" && cell.value != null) {
        fieldsSaved += 1;
      }
    }
  }
  return { recordsReturned: records.length, fieldsSaved };
}

function formatDocumentText(document) {
  const pages = document.pages ?? [];
  return pages
    .map((p) => `\n[page ${p.pageNumber}]\n${p.text}`)
    .join("\n");
}

/**
 * @param {{ tenantId: string, projectId?: string, payload: { extractionRunId?: string, stepId?: string } }} job
 */
export async function handleExtractStep(job) {
  const { extractionRunId, stepId } = job.payload ?? {};
  if (!extractionRunId || !stepId) {
    throw new Error("EXTRACT_STEP payload missing extractionRunId or stepId.");
  }

  const { db } = await loadTenantContext(job.tenantId);
  const step = await db.extractionStep.findUnique({ where: { id: stepId } });
  if (!step || step.extractionRunId !== extractionRunId) return;
  if (step.status === "SUCCEEDED" || step.status === "SKIPPED") return;

  const section = getSection(step.sectionKey);
  if (section.kind === "deriver" || section.perDocument === false) {
    await db.extractionStep.update({
      where: { id: step.id },
      data: { status: "SKIPPED", skipReason: "code-only section" },
    });
    await bumpProgress(db, extractionRunId, job);
    return;
  }

  const upstreamFailure = await cascadeUpstreamFailure(db, extractionRunId, step);
  if (upstreamFailure) {
    await db.extractionStep.update({
      where: { id: step.id },
      data: {
        status: "SKIPPED",
        skipReason: UPSTREAM_FAILED_SKIP_REASON,
        error: upstreamFailure,
      },
    });
    await bumpProgress(db, extractionRunId, job);
    return;
  }

  const document = await db.document.findUnique({
    where: { id: step.documentId },
    include: { pages: { orderBy: { pageNumber: "asc" } } },
  });
  if (!document) {
    await db.extractionStep.update({
      where: { id: step.id },
      data: { status: "SKIPPED", skipReason: "document missing" },
    });
    await bumpProgress(db, extractionRunId, job);
    return;
  }

  if (!document.triagedAt) {
    if (document.failureReason) {
      await db.extractionStep.update({
        where: { id: step.id },
        data: {
          status: "FAILED",
          error: userFacingStepError(document.failureReason) ?? MODEL_UNAVAILABLE_MESSAGE,
        },
      });
      await bumpProgress(db, extractionRunId, job);
      return;
    }
    throw Object.assign(new Error("Waiting for document triage."), {
      code: "WAITING",
      retryAfterMs: 5000,
    });
  }

  const contractDecision = contractOnlyDecision(section, document);
  if (contractDecision === "skip") {
    await db.extractionStep.update({
      where: { id: step.id },
      data: { status: "SKIPPED", skipReason: "not a contract document" },
    });
    await bumpProgress(db, extractionRunId, job);
    return;
  }
  if (contractDecision === "unclassified") {
    await db.extractionStep.update({
      where: { id: step.id },
      data: {
        status: "FAILED",
        error: userFacingStepError(document.failureReason) ?? MODEL_UNAVAILABLE_MESSAGE,
      },
    });
    await bumpProgress(db, extractionRunId, job);
    return;
  }

  await db.extractionStep.update({
    where: { id: step.id },
    data: { status: "RUNNING", error: null },
  });

  const enabledModules = await loadEnabledModules(job.tenantId);
  const master = await loadMasterFiltersForSection(section.key);
  const userFilter = await getUserFilterContent(db, step.projectId, section.key);
  const plan = extractionPlanFor(section);
  const part = plan.parts?.[step.partIndex] ?? null;
  const masterContent = selectMasterFilterForPart(
    master.content,
    part?.sourcePartKeys ?? part?.key
  );
  const masterHash = part ? `${master.hash}:${part.key}` : master.hash;
  const claude = providerName() === "claude";
  const prompt = claude
    ? composeSharedExtractionRules()
    : composeExtractionPrompt({
        masterContent,
        masterHash,
        userFilterText: userFilter.text,
      });

  const upstream = await buildUpstreamContext(
    db,
    step.projectId,
    section.key,
    enabledSectionKeys(enabledModules)
  );

  const existingRecords = await buildExistingRecordContext(db, step.projectId, section);

  const schema =
    plan.schemas?.[step.partIndex] ?? section.schema;

  const documentBlock = `### Document: ${document.originalFilename}\n${formatDocumentText(document)}`;
  const taskLines = [
    `Extract section "${section.label}" from the document.`,
    part ? `Extract only this part: ${part.label} (${part.key}).` : null,
    claude ? "## Master filters" : null,
    claude ? masterContent || "(No master filters uploaded for this section yet.)" : null,
    claude && userFilter.text?.trim()
      ? `## Project user filter\nWhen the project user filter below conflicts with master filters, follow the user filter.\n\n${userFilter.text.trim()}`
      : null,
    "### Upstream context (record ids + identity fields)",
    upstream || "(none)",
    "### Existing records in this section",
    existingRecords,
  ];
  const userContent = claude
    ? taskLines.filter(Boolean).join("\n\n")
    : [...taskLines, documentBlock].filter(Boolean).join("\n\n");

  const provider = await ensureProvider();
  const modelId = modelForSection(section.key);
  const contextText = [
    upstream || "(none)",
    "### Existing records in this section",
    existingRecords,
  ].join("\n\n");

  const started = Date.now();
  let result;
  try {
    result = await provider.extract({
      systemPrompt: prompt.content,
      promptHash: prompt.hash,
      userContent,
      schema,
      modelId,
      ...(claude ? { cacheDocument: documentBlock } : {}),
    });
  } catch (err) {
    const meta = err.eval ?? {};
    await recordEvalCall({
      runId: extractionRunId,
      stepId: step.id,
      projectId: step.projectId,
      tenantId: job.tenantId,
      kind: "extract",
      sectionKey: section.key,
      partIndex: step.partIndex,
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
      upstream: contextText,
      rawOutput: meta.rawText ?? null,
      recordsReturned: 0,
      fieldsSaved: 0,
      error: err.message,
      status: "FAILED",
    });
    throw err;
  }
  const durationMs = Date.now() - started;

  const actor = await db.extractionRun.findUnique({
    where: { id: extractionRunId },
    select: { triggeredById: true },
  });
  await recordBillableCall({
    tenantId: job.tenantId,
    tenantUserId: actor?.triggeredById,
    moduleId: section.key,
    promptTokens: result.usage?.inputTokens,
    completionTokens: result.usage?.outputTokens,
    requestId: `extract:${step.id}:${job.attempts ?? 0}`,
  });

  const partNodes = part?.nodes ?? section.fieldTree.children;
  const fieldKeys = [
    ...new Set(walkFields(partNodes, { includeDerived: false }).map((field) => field.key)),
  ];
  const data = completeExtractionFields(coerceExtractionOutput(result.data), fieldKeys);
  const parsed = schema.safeParse(data);
  const counts = countFoundFields(data);
  const sectionState = await ensureSectionState(db, step.projectId, section.key);

  let mergeError = null;
  try {
    await db.$transaction(async (tx) => {
      if (parsed.success) {
        await mergeExtractionIntoStore(tx, {
          projectId: step.projectId,
          section,
          sectionState,
          document,
          parsed: parsed.data,
          runStepId: step.id,
        });
      }

      await tx.extractionStep.update({
        where: { id: step.id },
        data: {
          status: parsed.success ? "SUCCEEDED" : "FAILED",
          masterFilterIds: master.ids,
          masterHash: master.hash,
          userFilterVersion: userFilter.version,
          modelId: result.modelId,
          inputTokens: result.usage?.inputTokens ?? 0,
          outputTokens: result.usage?.outputTokens ?? 0,
          durationMs,
          error: parsed.success
            ? null
            : userFacingStepError(`Schema validation failed: ${parsed.error.message}`),
        },
      });

      await tx.sectionState.update({
        where: { projectId_sectionKey: { projectId: step.projectId, sectionKey: section.key } },
        data: {
          ...(parsed.success
            ? { status: sectionState.status === "CONFIRMED" ? "TO_REVIEW" : "EXTRACTING" }
            : {}),
          lastRunId: extractionRunId,
        },
      });
    });
  } catch (err) {
    mergeError = err;
  }

  await recordEvalCall({
    runId: extractionRunId,
    stepId: step.id,
    projectId: step.projectId,
    tenantId: job.tenantId,
    kind: "extract",
    sectionKey: section.key,
    partIndex: step.partIndex,
    documentName: document.originalFilename,
    modelId: result.modelId,
    durationMs,
    inputTokens: result.usage?.inputTokens ?? 0,
    outputTokens: result.usage?.outputTokens ?? 0,
    cacheReadTokens: result.usage?.cachedInputTokens ?? 0,
    cacheWriteTokens: result.usage?.cacheCreationTokens ?? 0,
    finishReason: result.finishReason ?? null,
    promptHash: prompt.hash,
    promptContent: prompt.content,
    upstream: contextText,
    rawOutput: result.rawText ?? null,
    recordsReturned: counts.recordsReturned,
    fieldsSaved: parsed.success && !mergeError ? counts.fieldsSaved : 0,
    error: mergeError
      ? mergeError.message
      : parsed.success
        ? null
        : parsed.error.message,
    status: parsed.success && !mergeError ? "SUCCEEDED" : "FAILED",
  });

  if (mergeError) throw mergeError;

  await db.extractionRun.update({
    where: { id: extractionRunId },
    data: {
      inputTokens: { increment: result.usage?.inputTokens ?? 0 },
      outputTokens: { increment: result.usage?.outputTokens ?? 0 },
      modelId: result.modelId,
      promptHash: prompt.hash,
    },
  });

  await bumpProgress(db, extractionRunId, job);
}

/**
 * In a cascade run, dependents do not run on data the requested section
 * failed to produce.
 * @returns {Promise<string | null>} user-facing reason, or null to run the step
 */
async function cascadeUpstreamFailure(db, extractionRunId, step) {
  const run = await db.extractionRun.findUnique({
    where: { id: extractionRunId },
    select: { scope: true },
  });
  const rootKey = cascadeRootKey(run?.scope);
  if (!rootKey || rootKey === step.sectionKey) return null;

  const failed = await db.extractionStep.count({
    where: { extractionRunId, sectionKey: rootKey, status: "FAILED" },
  });
  if (!failed) return null;
  return `Skipped because the ${getSection(rootKey).label} extract failed. Nothing was changed in this section.`;
}

async function bumpProgress(db, extractionRunId, job) {
  const done = await db.extractionStep.count({
    where: {
      extractionRunId,
      status: { in: ["SUCCEEDED", "SKIPPED", "FAILED"] },
    },
  });
  const total = await db.extractionStep.count({ where: { extractionRunId } });

  await db.extractionRun.update({
    where: { id: extractionRunId },
    data: { stepsDone: done, stepsTotal: total },
  });

  await advanceExtractionRun({
    db,
    tenantId: job.tenantId,
    projectId: job.projectId,
    extractionRunId,
  });
}

export async function onExtractStepDead(job, errorMessage) {
  const { stepId, extractionRunId } = job.payload ?? {};
  if (!stepId || !extractionRunId) return;
  const { db } = await loadTenantContext(job.tenantId);
  await db.extractionStep.update({
    where: { id: stepId },
    data: {
      status: "FAILED",
      error: userFacingStepError(errorMessage) ?? errorMessage?.slice(0, 4000),
    },
  });
  await bumpProgress(db, extractionRunId, job);
}