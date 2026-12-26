import {
  ensureRootRecord,
  fieldIsProtected,
  findSingletonRecord,
  groupIdentityFor,
  recordMatchesIdentity,
  rehomeMisplacedRecords,
  sectionIsLocked,
} from "../field-store/repository.js";
import { toFieldValueStatus, toPrismaConfidence } from "../field-store/status.js";
import { quoteVerifiedOnPages } from "./quote-check.js";
import { confidenceFromDocument } from "./confidence.js";
import { ROOT_GROUP_PATH } from "../sections/field-tree/build-zod.js";
import { fieldKeysForGroup } from "../sections/field-tree/traverse.js";
import { normalizeRecordRef } from "./coerce-output.js";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function valuesEqual(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function parentPathFor(groupPath) {
  if (!groupPath || !groupPath.includes(".")) return "";
  return groupPath.slice(0, groupPath.lastIndexOf("."));
}

/**
 * Resolve a model parent ref onto a real section record id.
 * @param {{
 *   parentRef: string | null,
 *   groupPath: string,
 *   byId: Map<string, { id: string, groupPath?: string | null }>,
 *   tempToId: Map<string, string>,
 *   batchParentsByPath: Map<string, string>,
 * }} params
 * @returns {string | null}
 */
export function resolveParentRecordId({
  parentRef,
  groupPath,
  byId,
  tempToId,
  batchParentsByPath,
}) {
  const ref = normalizeRecordRef(parentRef);
  if (ref && UUID_RE.test(ref) && byId.has(ref)) return ref;
  if (ref && tempToId.has(ref)) return tempToId.get(ref) ?? null;
  const parentPath = parentPathFor(groupPath);
  if (groupPath.includes(".") && batchParentsByPath.has(parentPath)) {
    return batchParentsByPath.get(parentPath) ?? null;
  }
  return null;
}

/**
 * Apply LLM extraction output for one document × section (one part).
 * @param {object} tx prisma transaction
 * @param {{
 *   projectId: string,
 *   section: import("../sections/make-section.js").SectionDefinition,
 *   sectionState: object,
 *   document: object & { pages?: object[] },
 *   records: Array<object>,
 *   parsed: { records: Array<object> },
 *   runStepId: string,
 *   defaultConfidence?: string,
 * }} params
 */
export async function mergeExtractionIntoStore(tx, params) {
  const {
    projectId,
    section,
    sectionState,
    document,
    parsed,
    runStepId,
    defaultConfidence,
  } = params;

  const locked = sectionIsLocked(sectionState);
  const docConfidence = toPrismaConfidence(
    defaultConfidence ?? confidenceFromDocument(document)
  );

  await rehomeMisplacedRecords(tx, projectId, section);
  const existingRecords = await tx.sectionRecord.findMany({
    where: { projectId, sectionKey: section.key, deletedAt: null },
    include: { fieldValues: true },
  });
  const byId = new Map(existingRecords.map((r) => [r.id, r]));

  let sortOrder =
    Math.max(0, ...existingRecords.map((r) => r.sortOrder ?? 0)) + 1;
  let wrote = false;
  const tempToId = new Map();
  const batchParentsByPath = new Map();
  const pendingParents = [];

  const proposals = [...(parsed.records ?? [])].sort((a, b) => {
    const depth = (record) =>
      String(record?.group_path ?? "")
        .split(".")
        .filter(Boolean).length;
    return depth(a) - depth(b);
  });

  for (const proposed of proposals) {
    const groupPath =
      !proposed.group_path || proposed.group_path === ROOT_GROUP_PATH
        ? ""
        : proposed.group_path;
    const allowedKeys = fieldKeysForGroup(section.fieldTree.children, groupPath);
    const fieldEntries = Object.entries(proposed.fields ?? {}).filter(
      ([fieldKey, cell]) => cell && typeof cell === "object" && allowedKeys.has(fieldKey)
    );
    let record = null;
    const proposedRef = normalizeRecordRef(proposed.ref);
    const proposedParent = normalizeRecordRef(proposed.parent_record_ref);

    if (proposedRef && byId.has(proposedRef)) {
      const hit = byId.get(proposedRef);
      if ((hit.groupPath || "") === groupPath) record = hit;
    }
    if (!record && proposedRef && tempToId.has(proposedRef)) {
      record = byId.get(tempToId.get(proposedRef)) ?? null;
    }
    if (!record) {
      const identityKeys = groupIdentityFor(section, groupPath);
      if (identityKeys.length) {
        record =
          existingRecords.find(
            (r) =>
              r.groupPath === groupPath &&
              recordMatchesIdentity(r, proposed.fields ?? {}, identityKeys)
          ) ?? null;
      }
      if (!record) {
        record = findSingletonRecord(
          section,
          existingRecords,
          groupPath,
          resolveParentRecordId({
            parentRef: proposedParent,
            groupPath,
            byId,
            tempToId,
            batchParentsByPath,
          })
        );
      }
    }

    if (!record && fieldEntries.length === 0) continue;

    if (!record) {
      const parentRecordId = resolveParentRecordId({
        parentRef: proposedParent,
        groupPath,
        byId,
        tempToId,
        batchParentsByPath,
      });
      if (groupPath.includes(".") && !parentRecordId) continue;

      record = await tx.sectionRecord.create({
        data: {
          projectId,
          sectionKey: section.key,
          groupPath,
          parentRecordId,
          sortOrder: sortOrder++,
          origin: "AI",
        },
        include: { fieldValues: true },
      });
      existingRecords.push(record);
      byId.set(record.id, record);
    }

    if (!record) continue;

    if (proposedRef) tempToId.set(proposedRef, record.id);
    tempToId.set(record.id, record.id);
    batchParentsByPath.set(groupPath, record.id);
    pendingParents.push({ record, proposedParent, groupPath });

    for (const [fieldKey, cell] of fieldEntries) {

      const status = toFieldValueStatus(cell.status);
      const value = cell.value ?? null;

      let fieldValue = await tx.fieldValue.findUnique({
        where: { recordId_fieldKey: { recordId: record.id, fieldKey } },
        include: { candidates: { where: { state: "OPEN" } } },
      });

      if (!fieldValue) {
        fieldValue = await tx.fieldValue.create({
          data: {
            recordId: record.id,
            fieldKey,
            value: status === "FOUND" ? value : null,
            status,
            confidence: docConfidence,
            review: "PENDING",
          },
        });
        wrote = true;
      }

      const protectedField = fieldIsProtected(fieldValue, locked);
      const verified = cell.quote
        ? quoteVerifiedOnPages(cell.quote, document.pages)
        : false;

      if (protectedField) {
        if (status === "FOUND" && value != null && !valuesEqual(fieldValue.value, value)) {
          await tx.fieldCandidate.create({
            data: {
              fieldValueId: fieldValue.id,
              runStepId,
              value,
              confidence: docConfidence,
              tag: "NEW",
              state: "OPEN",
            },
          });
          wrote = true;
        }
        continue;
      }

      const wasEmpty =
        fieldValue.status === "NOT_FOUND" || fieldValue.value == null;
      const foundNow = status === "FOUND" && value != null;

      if (!foundNow) {
        if (wasEmpty) {
          await tx.fieldValue.update({
            where: { id: fieldValue.id },
            data: { status, value: null },
          });
        }
        continue;
      }

      if (wasEmpty && foundNow) {
        await tx.fieldValue.update({
          where: { id: fieldValue.id },
          data: {
            value,
            status: "FOUND",
            confidence: docConfidence,
          },
        });
      } else if (valuesEqual(fieldValue.value, value)) {
        // same value — additional source only (evidence below)
      } else if (docConfidence === "CONFIRMED") {
        await tx.fieldCandidate.create({
          data: {
            fieldValueId: fieldValue.id,
            runStepId,
            value: fieldValue.value,
            confidence: fieldValue.confidence,
            tag: "NEW",
            state: "ARCHIVED",
          },
        });
        await tx.fieldValue.update({
          where: { id: fieldValue.id },
          data: {
            value,
            status: "FOUND",
            confidence: "CONFIRMED",
            review: "PENDING",
          },
        });
      } else {
        await tx.fieldCandidate.create({
          data: {
            fieldValueId: fieldValue.id,
            runStepId,
            value,
            confidence: docConfidence,
            tag: "NEW",
            state: "OPEN",
          },
        });
        await tx.fieldValue.update({
          where: { id: fieldValue.id },
          data: { confidence: "CONFLICTING" },
        });
      }

      if (cell.quote) {
        const candidate = await tx.fieldCandidate.findFirst({
          where: { fieldValueId: fieldValue.id, runStepId },
          orderBy: { createdAt: "desc" },
        });
        await tx.evidenceItem.create({
          data: {
            projectId,
            sectionKey: section.key,
            recordId: record.id,
            fieldKey,
            candidateId: candidate?.id ?? null,
            documentId: document.id,
            documentName: document.originalFilename,
            page: cell.page ?? null,
            quote: cell.quote,
            verified,
          },
        });
      }
    }
  }

  for (const pending of pendingParents) {
    const parentRecordId = resolveParentRecordId({
      parentRef: pending.proposedParent,
      groupPath: pending.groupPath,
      byId,
      tempToId,
      batchParentsByPath,
    });
    if (!pending.groupPath.includes(".")) continue;
    if (!parentRecordId || pending.record.parentRecordId === parentRecordId) continue;
    await tx.sectionRecord.update({
      where: { id: pending.record.id },
      data: { parentRecordId },
    });
    pending.record.parentRecordId = parentRecordId;
  }

  if (wrote && (locked || sectionState.status === "NOT_STARTED")) {
    await tx.sectionState.update({
      where: { projectId_sectionKey: { projectId, sectionKey: section.key } },
      data: { status: "TO_REVIEW" },
    });
  }

  await ensureRootRecord(tx, projectId, section.key);
  return wrote;
}