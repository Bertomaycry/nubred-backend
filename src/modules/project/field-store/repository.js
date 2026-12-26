import { fieldKeysForGroup, listGroups, walkFields } from "../sections/field-tree/traverse.js";
import { getSection } from "../sections/registry.js";
import { badgeForField } from "./status.js";

export async function ensureSectionState(db, projectId, sectionKey) {
  return db.sectionState.upsert({
    where: { projectId_sectionKey: { projectId, sectionKey } },
    create: { projectId, sectionKey, status: "NOT_STARTED" },
    update: {},
  });
}

export async function ensureRootRecord(db, projectId, sectionKey) {
  const existing = await db.sectionRecord.findFirst({
    where: {
      projectId,
      sectionKey,
      groupPath: "",
      parentRecordId: null,
      deletedAt: null,
    },
  });
  if (existing) return existing;
  return db.sectionRecord.create({
    data: {
      projectId,
      sectionKey,
      groupPath: "",
      sortOrder: 0,
      origin: "VM",
    },
  });
}

export async function listSectionRecords(db, projectId, sectionKey) {
  await rehomeMisplacedRecords(db, projectId, getSection(sectionKey));
  return db.sectionRecord.findMany({
    where: { projectId, sectionKey, deletedAt: null },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    include: {
      fieldValues: {
        include: {
          candidates: {
            where: { state: "OPEN" },
            orderBy: { createdAt: "desc" },
          },
        },
      },
    },
  });
}

/** Group that owns this field key, or null when the key is missing or ambiguous. */
export function groupPathForField(section, fieldKey) {
  const hits = walkFields(section.fieldTree.children, { includeDerived: true }).filter(
    (field) => field.key === fieldKey
  );
  if (hits.length !== 1) return null;
  return hits[0]._groupPath || "";
}

/**
 * Move field values that were stored on the wrong group record.
 * A model `ref` to the empty root row used to park grouped fields there.
 */
export async function rehomeMisplacedRecords(db, projectId, section) {
  const records = await db.sectionRecord.findMany({
    where: { projectId, sectionKey: section.key, deletedAt: null },
    include: { fieldValues: true },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });

  for (const record of records) {
    const here = fieldKeysForGroup(section.fieldTree.children, record.groupPath || "");
    const misplaced = (record.fieldValues ?? []).filter((fv) => !here.has(fv.fieldKey));
    if (!misplaced.length) continue;

    const byPath = new Map();
    for (const fv of misplaced) {
      const path = groupPathForField(section, fv.fieldKey);
      if (path == null || path === (record.groupPath || "")) continue;
      if (!byPath.has(path)) byPath.set(path, []);
      byPath.get(path).push(fv);
    }

    for (const [path, fields] of byPath) {
      let target = records.find(
        (row) => row.id !== record.id && (row.groupPath || "") === path
      );
      if (!target) {
        target = await db.sectionRecord.create({
          data: {
            projectId,
            sectionKey: section.key,
            groupPath: path,
            parentRecordId: record.parentRecordId ?? null,
            sortOrder: record.sortOrder ?? 0,
            origin: record.origin === "VM" ? "AI" : record.origin,
          },
          include: { fieldValues: true },
        });
        records.push(target);
      }

      const taken = new Set((target.fieldValues ?? []).map((fv) => fv.fieldKey));
      for (const fv of fields) {
        if (taken.has(fv.fieldKey)) continue;
        await db.fieldValue.update({
          where: { id: fv.id },
          data: { recordId: target.id },
        });
        await db.evidenceItem.updateMany({
          where: { recordId: record.id, fieldKey: fv.fieldKey },
          data: { recordId: target.id },
        });
        taken.add(fv.fieldKey);
        target.fieldValues = [...(target.fieldValues ?? []), { ...fv, recordId: target.id }];
      }
    }
  }
}

export async function loadSectionStore(db, projectId, sectionKey) {
  const section = getSection(sectionKey);
  const [state, records] = await Promise.all([
    ensureSectionState(db, projectId, sectionKey),
    listSectionRecords(db, projectId, sectionKey),
  ]);

  const flatFields = [];
  for (const record of records) {
    for (const fv of record.fieldValues) {
      const open = fv.candidates?.length ?? 0;
      flatFields.push({
        recordId: record.id,
        groupPath: record.groupPath,
        fieldKey: fv.fieldKey,
        value: fv.value,
        status: fv.status,
        confidence: fv.confidence,
        review: fv.review,
        openCandidates: open,
        badge: badgeForField(fv, open),
        required: false,
      });
    }
  }

  return { section, state, records, flatFields };
}

/**
 * Identity match for repeatable groups.
 * @param {object} record existing SectionRecord with fieldValues
 * @param {Record<string, unknown>} identityValues from LLM
 * @param {string[]} identityKeys
 */
export function recordMatchesIdentity(record, identityValues, identityKeys) {
  if (!identityKeys?.length) return false;
  const byKey = new Map(record.fieldValues.map((f) => [f.fieldKey, f.value]));
  return identityKeys.every((key) => {
    const a = normalizeScalar(byKey.get(key));
    const b = normalizeScalar(identityValues[key]);
    return a && b && a === b;
  });
}

function normalizeScalar(value) {
  if (value == null) return null;
  if (typeof value === "object" && value !== null && "text" in value) {
    return String(value.text).trim().toLowerCase();
  }
  return String(value).trim().toLowerCase();
}

export function groupIdentityFor(section, groupPath) {
  const groups = listGroups(section.fieldTree.children);
  const hit = groups.find((g) => g.path === groupPath || g.key === groupPath);
  return hit?.identity ?? [];
}

function singletonKey(section, record) {
  const path = record.groupPath || "";
  const groups = listGroups(section.fieldTree.children);
  const hit = path ? groups.find((group) => group.path === path) : null;
  if (hit?.repeatable || (!hit && path)) return null;
  const nested = groups.some(
    (group) => group.repeatable && path.startsWith(`${group.path}.`)
  );
  return nested ? `${path}\0${record.parentRecordId ?? ""}` : path;
}

/** One row per non-repeatable group. Repeatable groups are unchanged. */
export function collapseSingletonRecords(section, records) {
  const live = (records ?? []).filter((record) => !record.deletedAt);
  const winner = new Map();
  for (const record of live) {
    const key = singletonKey(section, record);
    if (key == null) continue;
    const current = winner.get(key);
    if (!current || (record.sortOrder ?? 0) < (current.sortOrder ?? 0)) {
      winner.set(key, record);
    }
  }

  const emitted = new Set();
  const out = [];
  for (const record of live) {
    const key = singletonKey(section, record);
    if (key == null) {
      out.push(record);
      continue;
    }
    if (emitted.has(key)) continue;
    emitted.add(key);
    out.push(winner.get(key));
  }
  return out;
}

export function findSingletonRecord(section, records, groupPath, parentRecordId) {
  const probe = {
    groupPath: groupPath || "",
    parentRecordId: parentRecordId ?? null,
  };
  const key = singletonKey(section, probe);
  if (key == null) return null;
  return (
    collapseSingletonRecords(section, records).find(
      (record) => singletonKey(section, record) === key
    ) ?? null
  );
}

export function sectionIsLocked(state) {
  return state?.status === "CONFIRMED";
}

export function fieldIsProtected(fieldValue, sectionLocked) {
  if (sectionLocked) return true;
  const review = fieldValue?.review;
  return review === "ACCEPTED" || review === "EDITED" || review === "GAP";
}