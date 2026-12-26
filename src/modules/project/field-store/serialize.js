import { walkFields } from "../sections/field-tree/traverse.js";
import { collapseSingletonRecords } from "./repository.js";
import { badgeForField } from "./status.js";
import { computeChipCounts } from "./chip-counts.js";

export function serializeSectionList(
  enabledSections,
  states,
  countBySection,
  messages = {},
  dependents = {}
) {
  return enabledSections.map((section) => {
    const state = states.find((s) => s.sectionKey === section.key);
    return {
      key: section.key,
      label: section.label,
      order: section.order,
      kind: section.kind,
      status: state?.status ?? "NOT_STARTED",
      upstreamChangedAt: state?.upstreamChangedAt,
      confirmedAt: state?.confirmedAt,
      chipCounts: countBySection[section.key]?.chipCounts ?? null,
      extractionMessage: messages[section.key] ?? null,
      dependents: dependents[section.key] ?? [],
    };
  });
}

/**
 * Chip counts for fields extraction actually stored.
 * Placeholders are not included, so an empty save still reports all = 0.
 */
export function storedChipAll(section, records) {
  const flat = [];
  for (const record of records ?? []) {
    if (record.deletedAt) continue;
    const path = record.groupPath || "";
    for (const fv of record.fieldValues ?? []) {
      const def = defFor(section, path, fv.fieldKey);
      if (!def || def.derive) continue;
      flat.push({
        fieldKey: fv.fieldKey,
        badge: badgeForField({ ...fv, derive: false }, openCount(fv)),
        required: Boolean(def.required),
      });
    }
  }
  return computeChipCounts(section, flat).chipCounts.all;
}

function fieldsForChipCounts(records) {
  return (records ?? []).flatMap((record) =>
    (record.fields ?? []).map((field) => ({
      ...field,
      placeholder: record.placeholder === true,
    }))
  );
}

export function displayedChipCounts(section, records) {
  const expanded = expandSectionRecords(section, records, []);
  return computeChipCounts(section, fieldsForChipCounts(expanded));
}

export function serializeSectionPayload(section, state, records, evidence) {
  const expanded = expandSectionRecords(section, records, evidence);
  const { chipCounts, requiredMissing } = computeChipCounts(
    section,
    fieldsForChipCounts(expanded)
  );

  return {
    sectionKey: section.key,
    label: section.label,
    kind: section.kind,
    status: state.status,
    upstreamChangedAt: state.upstreamChangedAt,
    confirmedAt: state.confirmedAt,
    records: expanded,
    chipCounts,
    requiredMissing,
    reviewTabs: section.rules?.reviewTabs ?? [],
  };
}

const defsCache = new WeakMap();

function defsByGroup(section) {
  let cached = defsCache.get(section);
  if (cached) return cached;
  cached = new Map();
  for (const def of walkFields(section.fieldTree.children, { includeDerived: true })) {
    const path = def._groupPath || "";
    if (!cached.has(path)) cached.set(path, []);
    cached.get(path).push(def);
  }
  defsCache.set(section, cached);
  return cached;
}

function defFor(section, groupPath, fieldKey) {
  return (defsByGroup(section).get(groupPath || "") ?? []).find((def) => def.key === fieldKey);
}

function openCount(fv) {
  return fv.candidates?.filter((c) => c.state === "OPEN")?.length ?? 0;
}

function sourcesFor(evidence, recordId, fieldKey) {
  if (!recordId) return [];
  return (evidence ?? [])
    .filter((item) => item.recordId === recordId && item.fieldKey === fieldKey)
    .map((item) => ({
      documentId: item.documentId ?? null,
      documentName: item.documentName,
      page: item.page ?? null,
      quote: item.quote,
    }));
}

function presentField(def, fv, sources) {
  const row = { ...fv, derive: Boolean(def?.derive), value: fv.value ?? null };
  return {
    fieldKey: fv.fieldKey,
    label: def?.label ?? fv.fieldKey,
    value: row.value,
    status: fv.status ?? "NOT_FOUND",
    confidence: fv.confidence ?? "PROVISIONAL",
    review: fv.review ?? "PENDING",
    badge: badgeForField(row, openCount(fv)),
    required: Boolean(def?.required),
    readOnly: Boolean(def?.derive),
    candidates: (fv.candidates ?? []).map(serializeCandidate),
    sources,
  };
}

function missingField(def) {
  return presentField(
    def,
    {
      fieldKey: def.key,
      value: null,
      status: "NOT_FOUND",
      confidence: "PROVISIONAL",
      review: "PENDING",
      candidates: [],
    },
    []
  );
}

function fieldsForRecord(defs, record, evidence) {
  const byKey = new Map((record?.fieldValues ?? []).map((fv) => [fv.fieldKey, fv]));
  return defs.map((def) => {
    const fv = byKey.get(def.key);
    if (!fv) return missingField(def);
    return presentField(def, fv, sourcesFor(evidence, record.id, def.key));
  });
}

function placeholderRecord(groupPath, parentRecordId, defs) {
  return {
    id: null,
    groupPath,
    parentRecordId,
    sortOrder: 0,
    origin: null,
    tag: null,
    deletedAt: null,
    placeholder: true,
    fields: defs.map((def) => missingField(def)),
  };
}

/** Real records plus one empty row for every group that has none. */
export function expandSectionRecords(section, records, evidence = []) {
  const grouped = defsByGroup(section);
  const live = collapseSingletonRecords(section, records);
  const byPath = new Map();
  for (const record of live) {
    const path = record.groupPath || "";
    if (!byPath.has(path)) byPath.set(path, []);
    byPath.get(path).push(record);
  }

  const out = live.map((record) => {
    const path = record.groupPath || "";
    return {
      id: record.id,
      groupPath: path,
      parentRecordId: record.parentRecordId ?? null,
      sortOrder: record.sortOrder,
      origin: record.origin,
      tag: record.tag ?? null,
      deletedAt: null,
      placeholder: false,
      fields: fieldsForRecord(grouped.get(path) ?? [], record, evidence),
    };
  });

  for (const [path, groupDefs] of grouped) {
    if (!groupDefs.length || (byPath.get(path) ?? []).length) continue;
    if (!path.includes(".")) {
      out.push(placeholderRecord(path, null, groupDefs));
      continue;
    }
    const parentPath = path.slice(0, path.lastIndexOf("."));
    const parents = (byPath.get(parentPath) ?? []).filter((record) => record.id);
    if (!parents.length) {
      out.push(placeholderRecord(path, null, groupDefs));
      continue;
    }
    for (const parent of parents) {
      out.push(placeholderRecord(path, parent.id, groupDefs));
    }
  }

  return out;
}

function serializeCandidate(row) {
  return {
    id: row.id,
    value: row.value,
    confidence: row.confidence,
    tag: row.tag,
    state: row.state,
    createdAt: row.createdAt,
  };
}