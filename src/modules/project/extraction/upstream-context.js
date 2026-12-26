import { getSection } from "../sections/registry.js";
import { fieldKeysForGroup, listGroups, walkFields } from "../sections/field-tree/traverse.js";
import { READING_ORDER } from "../sections/field-tree/types.js";
import { groupIdentityFor } from "../field-store/repository.js";

const MAX_RECORDS = 40;
const MAX_FALLBACK_FIELDS = 3;
const MAX_VALUE_CHARS = 120;

function hasValue(field) {
  if (!field || field.value == null) return false;
  if (field.status === "NOT_FOUND" || field.status === "NOT_APPLICABLE") return false;
  if (typeof field.value === "string" && !field.value.trim()) return false;
  return true;
}

function shortValue(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (!text) return "";
  return text.length > MAX_VALUE_CHARS ? `${text.slice(0, MAX_VALUE_CHARS - 1)}…` : text;
}

/**
 * Sections and groups this section is allowed to see.
 * `contract.parties` means that group only. `*` means every other enabled section.
 * @param {string} sectionKey
 * @param {string[]} [enabledKeys]
 * @returns {Array<{ sectionKey: string, qualifier: string | null }>}
 */
export function contextTargets(sectionKey, enabledKeys) {
  const section = getSection(sectionKey);
  const enabled = new Set(enabledKeys ?? READING_ORDER);
  const raw = section.contextFields ?? [];
  if (raw.includes("*")) {
    return READING_ORDER.filter((key) => key !== sectionKey && enabled.has(key)).map((key) => ({
      sectionKey: key,
      qualifier: null,
    }));
  }

  const targets = [];
  for (const entry of raw) {
    const [key, ...rest] = String(entry).split(".");
    if (!key || key === sectionKey || !enabled.has(key) || !READING_ORDER.includes(key)) continue;
    targets.push({ sectionKey: key, qualifier: rest.join(".") || null });
  }
  return targets;
}

function groupForQualifier(section, qualifier) {
  if (!qualifier) return null;
  return (
    listGroups(section.fieldTree.children).find(
      (group) => group.path === qualifier || group.key === qualifier
    ) ?? null
  );
}

/** Records that match a group path, or that carry the named field. */
export function recordsForQualifier(section, records, qualifier) {
  if (!qualifier) return records ?? [];
  const group = groupForQualifier(section, qualifier);
  if (group) {
    return (records ?? []).filter((record) => (record.groupPath || "") === group.path);
  }
  const paths = new Set(
    walkFields(section.fieldTree.children, { includeDerived: true })
      .filter((field) => field.key === qualifier)
      .map((field) => field._groupPath || "")
  );
  if (!paths.size) return [];
  return (records ?? []).filter((record) => paths.has(record.groupPath || ""));
}

/** One line: id, group, and identity values only. */
export function formatRecordLine(section, record, qualifier) {
  const path = record.groupPath || "root";
  const groupMatch = Boolean(groupForQualifier(section, qualifier));
  const identity = groupIdentityFor(section, record.groupPath || "");
  const wanted =
    qualifier && !groupMatch
      ? [...new Set([...identity, qualifier])]
      : identity.length
        ? identity
        : null;
  const values = [];
  for (const field of record.fieldValues ?? []) {
    if (!hasValue(field)) continue;
    if (wanted && !wanted.includes(field.fieldKey)) continue;
    values.push(`${field.fieldKey}=${shortValue(field.value)}`);
    if (!wanted && values.length >= MAX_FALLBACK_FIELDS) break;
  }
  return [record.id, path, ...values].join(" | ");
}

export function formatRecordContext(section, records, qualifier = null, limit = MAX_RECORDS) {
  const matched = recordsForQualifier(section, records, qualifier).slice(0, limit);
  if (!matched.length) return "";
  return matched.map((record) => formatRecordLine(section, record, qualifier)).join("\n");
}

async function loadContextRecords(db, projectId, sectionKey) {
  return db.sectionRecord.findMany({
    where: { projectId, sectionKey, deletedAt: null },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    take: MAX_RECORDS,
    select: {
      id: true,
      groupPath: true,
      fieldValues: { select: { fieldKey: true, value: true, status: true } },
    },
  });
}

/**
 * Compact digest for the sections this one references.
 * @param {import("@prisma/client").PrismaClient} db
 * @param {string} projectId
 * @param {string} sectionKey
 * @param {string[]} [enabledKeys]
 */
export async function buildUpstreamContext(db, projectId, sectionKey, enabledKeys) {
  const parts = [];
  for (const target of contextTargets(sectionKey, enabledKeys)) {
    const section = getSection(target.sectionKey);
    const records = await loadContextRecords(db, projectId, target.sectionKey);
    const body = formatRecordContext(section, records, target.qualifier);
    if (!body) continue;
    const label = target.qualifier ? `${target.sectionKey}.${target.qualifier}` : target.sectionKey;
    parts.push(`## ${label}\n${body}`);
  }
  return parts.join("\n\n");
}

/**
 * Existing rows in the section being extracted, with identity fields so the model can reuse ids.
 * @param {import("@prisma/client").PrismaClient} db
 * @param {string} projectId
 * @param {import("../sections/make-section.js").SectionDefinition} section
 */
export async function buildExistingRecordContext(db, projectId, section) {
  const records = await loadContextRecords(db, projectId, section.key);
  const rootFieldCount = fieldKeysForGroup(section.fieldTree.children, "").size;
  const visible = records.filter(
    (record) => (record.groupPath || "") !== "" || rootFieldCount > 0
  );
  return formatRecordContext(section, visible) || "(none)";
}
