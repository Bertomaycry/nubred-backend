import { downstreamWarning } from "./context.js";
import { requireSectionKey } from "../review/load.js";
import { editField } from "../field-store/actions.js";
import { listSectionRecords } from "../field-store/repository.js";
import { recordsToPayload } from "../field-store/payload.js";
import { ensureFieldTarget, isMultiField, resolveFieldTarget } from "./field-target.js";
import {
  coerceLlmValue,
  fieldLabelFromPath,
  stringifyDisplay,
} from "./intents.js";

/**
 * Chat writes the field value, same as v1 apply. The v1 body still sends fieldPath.
 */
export async function applyChatChanges({
  db,
  projectId,
  sectionKey,
  userId,
  changes,
  reason,
}) {
  if (!changes?.length) {
    throw Object.assign(new Error("No field changes to apply."), { code: 400 });
  }
  const section = requireSectionKey(sectionKey);
  const records = await listSectionRecords(db, projectId, sectionKey);

  const applied = [];
  const issues = [];

  for (const change of changes) {
    const fieldPath = change.fieldPath ?? change.field_path;
    const recordId = change.recordId ?? change.record_id;
    const fieldKey = change.fieldKey ?? change.field_key;
    const value =
      "value" in change ? change.value : coerceLlmValue(change.new_value ?? change.newValue);

    try {
      const resolved = resolveFieldTarget(section, records, { fieldPath, recordId, fieldKey });
      const target = await ensureFieldTarget(db, {
        projectId,
        sectionKey,
        records,
        target: resolved,
      });
      const previousValue = resolved.value;
      const nextValue = coerceStoredValue(resolved.type, value);
      await editField(db, {
        projectId,
        sectionKey,
        recordId: target.recordId,
        fieldKey: target.fieldKey,
        value: nextValue,
        userId,
        reason,
        source: "CHATBOT",
      });
      rememberValue(records, target.recordId, target.fieldKey, nextValue);
      applied.push({
        fieldPath: target.fieldPath || fieldPath,
        fieldLabel:
          change.fieldLabel ??
          change.field_label ??
          target.label ??
          fieldLabelFromPath(fieldPath || target.fieldPath),
        previousValue: previousValue === undefined ? null : previousValue,
        newValue: nextValue,
        recordId: target.recordId,
        fieldKey: target.fieldKey,
      });
    } catch (error) {
      if (error.code === 400) {
        issues.push({
          fieldPath: fieldPath ?? null,
          message: error.message,
        });
        continue;
      }
      throw error;
    }
  }

  if (!applied.length) {
    throw Object.assign(
      new Error(issues[0]?.message ?? "None of the proposed values fit the target field schema."),
      { code: 400, issues }
    );
  }

  await db.sectionState.updateMany({
    where: { projectId, sectionKey, status: "NOT_STARTED" },
    data: { status: "TO_REVIEW" },
  });

  const latest = await listSectionRecords(db, projectId, sectionKey);
  const warning = await downstreamWarning(db, projectId, sectionKey);
  return {
    applied,
    issues,
    warning,
    section: {
      id: `${projectId}:${sectionKey}`,
      sectionKey,
      status: "SUCCEEDED",
      payload: recordsToPayload(latest, section),
      fieldMeta: {},
      reviewState: {},
      updatedAt: new Date(),
    },
  };
}

function coerceStoredValue(type, value) {
  if (!isMultiField(type) || value == null || Array.isArray(value)) return value;
  return [value];
}

function rememberValue(records, recordId, fieldKey, value) {
  const record = records.find((row) => row.id === recordId);
  if (!record) return;
  record.fieldValues ??= [];
  const existing = record.fieldValues.find((row) => row.fieldKey === fieldKey);
  if (existing) existing.value = value;
  else record.fieldValues.push({ fieldKey, value });
}

export async function appendFieldEvidence({
  db,
  projectId,
  sectionKey,
  recordId,
  fieldKey,
  sources,
  documents,
}) {
  if (!recordId || !fieldKey) return;

  const byName = new Map(
    (documents ?? []).map((doc) => [doc.originalFilename.toLowerCase(), doc])
  );

  const items = (sources ?? [])
    .filter((s) => s.quote)
    .map((source) => {
      const name = String(source.document_name ?? source.documentName ?? "").trim();
      const match = byName.get(name.toLowerCase());
      return {
        projectId,
        sectionKey,
        recordId,
        fieldKey,
        documentId: match?.id ?? null,
        documentName: name || match?.originalFilename || "unknown",
        page: Number.isInteger(source.page) ? source.page : null,
        quote: String(source.quote ?? ""),
        verified: false,
      };
    });

  if (items.length) await db.evidenceItem.createMany({ data: items });
}

export function changeCountMessage(applied) {
  const n = applied.length;
  return `Change applied ${n} field${n === 1 ? "" : "s"} affected.`;
}

export function toChangeCards(applied) {
  return applied.map((item) => ({
    fieldPath: item.fieldPath,
    fieldLabel: item.fieldLabel,
    previousValue: item.previousValue,
    previousDisplay: stringifyDisplay(item.previousValue) ?? "—",
    newValue: item.newValue,
    newDisplay: stringifyDisplay(item.newValue) ?? "—",
    recordId: item.recordId,
    fieldKey: item.fieldKey,
  }));
}
