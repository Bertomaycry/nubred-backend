import { listGroups, walkFields } from "../sections/field-tree/traverse.js";
import { addRecord } from "../field-store/actions.js";
import { ensureRootRecord } from "../field-store/repository.js";
import { parseFieldPath } from "../review/path.js";

function badRequest(message) {
  return Object.assign(new Error(message), { code: 400 });
}

function recordsFor(records, groupPath, parentRecordId) {
  return (records ?? [])
    .filter(
      (record) =>
        (record.groupPath || "") === groupPath &&
        (record.parentRecordId ?? null) === (parentRecordId ?? null) &&
        !record.deletedAt
    )
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
}

/**
 * Map a v1 fieldPath, or recordId + fieldKey, onto one field in the v2 store.
 * Accepts `contract_title`, `term.effective_date`, `parties[0].name_as_written`,
 * and `phase[0].location[1].country`.
 */
export function resolveFieldTarget(section, records, { fieldPath, recordId, fieldKey } = {}) {
  const fields = walkFields(section.fieldTree.children, { includeDerived: true });

  if (recordId && fieldKey) {
    const record = (records ?? []).find((row) => row.id === recordId && !row.deletedAt);
    if (!record) throw badRequest("recordId is not a record in this section.");
    const def = fields.find(
      (field) => field.key === fieldKey && (field._groupPath ?? "") === (record.groupPath || "")
    );
    if (!def) throw badRequest(`Unknown fieldKey "${fieldKey}" for this record.`);
    const siblings = recordsFor(records, record.groupPath || "", record.parentRecordId);
    const index = Math.max(0, siblings.findIndex((row) => row.id === record.id));
    const stored = record.fieldValues?.find((row) => row.fieldKey === fieldKey);
    return targetFrom(def, record, {
      index,
      fieldPath: fieldPath || fieldPathFromRecord(section, records, record, fieldKey),
      value: stored?.value ?? null,
    });
  }

  if (!fieldPath) throw badRequest("fieldPath is required.");
  const tokens = stripListIndex(section, parseFieldPath(fieldPath));
  const groupPaths = new Set(listGroups(section.fieldTree.children).map((group) => group.path));

  /** @type {{ groupPath: string, index: number, recordId: string | null }[]} */
  const stack = [];
  let i = 0;

  while (i < tokens.length) {
    const token = tokens[i];
    if (token.type === "index") throw badRequest(`Invalid fieldPath "${fieldPath}".`);

    const parent = stack[stack.length - 1] ?? null;
    const nextPath = parent ? `${parent.groupPath}.${token.key}` : token.key;
    if (groupPaths.has(nextPath)) {
      i += 1;
      let index = 0;
      if (tokens[i]?.type === "index") {
        index = tokens[i].index;
        i += 1;
      }
      const parentRecordId = parent?.recordId ?? null;
      const row = recordsFor(records, nextPath, parentRecordId)[index] ?? null;
      stack.push({ groupPath: nextPath, index, recordId: row?.id ?? null });
      continue;
    }

    if (i !== tokens.length - 1) {
      throw badRequest(`Unknown fieldPath "${fieldPath}" for this section.`);
    }

    const groupPath = parent?.groupPath ?? "";
    const def = fields.find(
      (field) => field.key === token.key && (field._groupPath ?? "") === groupPath
    );
    if (!def) throw badRequest(`Unknown fieldPath "${fieldPath}" for this section.`);

    const index = parent?.index ?? 0;
    const parentRecordId = stack.length > 1 ? stack[stack.length - 2].recordId : null;
    const row = groupPath
      ? recordsFor(records, groupPath, parentRecordId)[index] ?? null
      : recordsFor(records, "", null)[0] ?? null;
    const stored = row?.fieldValues?.find((item) => item.fieldKey === def.key);
    return targetFrom(def, row, {
      index,
      fieldPath: canonicalPath(fieldPath, tokens),
      groupPath,
      parentRecordId: groupPath ? parentRecordId : null,
      value: stored?.value ?? null,
      chain: stack,
    });
  }

  throw badRequest(`Unknown fieldPath "${fieldPath}" for this section.`);
}

function targetFrom(def, record, extra) {
  return {
    recordId: record?.id ?? null,
    fieldKey: def.key,
    groupPath: extra.groupPath ?? record?.groupPath ?? "",
    parentRecordId: extra.parentRecordId ?? record?.parentRecordId ?? null,
    index: extra.index,
    fieldPath: extra.fieldPath,
    label: def.label ?? def.key,
    readOnly: Boolean(def.derive),
    type: def.type,
    value: extra.value ?? null,
    chain: extra.chain ?? [],
  };
}

const MULTI_TYPES = new Set(["list", "option_multi", "ref_multi"]);

export function isMultiField(type) {
  return MULTI_TYPES.has(type);
}

/** languages[0] is the languages list, not a repeatable group row. */
function stripListIndex(section, tokens) {
  if (tokens.length < 2 || tokens[tokens.length - 1].type !== "index") return tokens;
  const head = tokens.slice(0, -1);
  if (head[head.length - 1]?.type !== "key") return tokens;

  const fields = walkFields(section.fieldTree.children, { includeDerived: true });
  const groupPaths = new Set(listGroups(section.fieldTree.children).map((group) => group.path));
  let groupPath = "";
  for (let i = 0; i < head.length - 1; i += 1) {
    const token = head[i];
    if (token.type !== "key") continue;
    const nextPath = groupPath ? `${groupPath}.${token.key}` : token.key;
    if (groupPaths.has(nextPath)) groupPath = nextPath;
  }
  const key = head[head.length - 1].key;
  const def = fields.find(
    (field) => field.key === key && (field._groupPath ?? "") === groupPath
  );
  return def && isMultiField(def.type) ? head : tokens;
}

function canonicalPath(fieldPath, tokens) {
  const raw = parseFieldPath(fieldPath);
  if (raw.length === tokens.length) return fieldPath;
  return fieldPath.replace(/\[\d+\]$/, "");
}

export function fieldPathFromRecord(section, records, record, fieldKey) {
  if (!record?.groupPath) return fieldKey;
  const groups = listGroups(section.fieldTree.children);
  const chain = [];
  let current = record;
  const seen = new Set();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    chain.unshift(current);
    current = current.parentRecordId
      ? (records ?? []).find((row) => row.id === current.parentRecordId)
      : null;
  }

  const parts = [];
  for (const row of chain) {
    if (!row.groupPath) continue;
    const group = groups.find((item) => item.path === row.groupPath);
    const siblings = recordsFor(records, row.groupPath, row.parentRecordId);
    const index = Math.max(0, siblings.findIndex((item) => item.id === row.id));
    const key = row.groupPath.split(".").pop();
    parts.push(group?.repeatable ? `${key}[${index}]` : key);
  }
  return `${parts.join(".")}.${fieldKey}`;
}

/**
 * Find or create the record this target writes to, including parent rows.
 */
export async function ensureFieldTarget(db, { projectId, sectionKey, records, target }) {
  if (target.readOnly) throw badRequest(`"${target.fieldKey}" is read-only.`);
  if (target.recordId) return target;

  if (!target.groupPath) {
    const root = await ensureRootRecord(db, projectId, sectionKey);
    if (!(records ?? []).some((row) => row.id === root.id)) {
      records.push({ ...root, fieldValues: root.fieldValues ?? [] });
    }
    return { ...target, recordId: root.id, parentRecordId: null };
  }

  const chain = target.chain?.length
    ? target.chain
    : [{ groupPath: target.groupPath, index: target.index ?? 0, recordId: null }];

  let parentRecordId = null;
  let record = null;
  for (const step of chain) {
    record = await ensureGroupRecord(db, {
      projectId,
      sectionKey,
      records,
      groupPath: step.groupPath,
      parentRecordId,
      index: step.index,
    });
    step.recordId = record.id;
    parentRecordId = record.id;
  }

  const ownerParentId = chain.length > 1 ? chain[chain.length - 2].recordId : null;
  return { ...target, recordId: record.id, parentRecordId: ownerParentId };
}

async function ensureGroupRecord(db, { projectId, sectionKey, records, groupPath, parentRecordId, index }) {
  const rows = recordsFor(records, groupPath, parentRecordId);
  if (rows[index]) return rows[index];

  let created = null;
  for (let n = rows.length; n <= index; n += 1) {
    created = await addRecord(db, {
      projectId,
      sectionKey,
      groupPath,
      parentRecordId,
    });
    records.push({ ...created, fieldValues: [] });
  }
  return created;
}
