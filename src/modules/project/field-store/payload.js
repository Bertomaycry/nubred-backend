import { listGroups } from "../sections/field-tree/traverse.js";

/** Build nested payload for chat helpers from flat field store rows. */
export function recordsToPayload(records, section) {
  const list = (records ?? []).filter((record) => !record.deletedAt);
  if (!section?.fieldTree) return legacyPayload(list);

  const groups = listGroups(section.fieldTree.children);
  const root = {};
  const rootRecord = list.find((record) => !record.groupPath);
  for (const fv of rootRecord?.fieldValues ?? []) {
    root[fv.fieldKey] = fv.value;
  }
  fillGroups(root, list, groups, null, "");
  return root;
}

function fillGroups(target, records, groups, parentRecordId, parentPath) {
  const prefix = parentPath ? `${parentPath}.` : "";
  const direct = groups.filter((group) => {
    if (!parentPath) return !group.path.includes(".");
    return group.path.startsWith(prefix) && !group.path.slice(prefix.length).includes(".");
  });

  for (const group of direct) {
    const rows = records
      .filter(
        (record) =>
          record.groupPath === group.path &&
          (record.parentRecordId ?? null) === (parentRecordId ?? null)
      )
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    const items = rows.map((row) => {
      const item = {};
      for (const fv of row.fieldValues ?? []) item[fv.fieldKey] = fv.value;
      fillGroups(item, records, groups, row.id, group.path);
      return item;
    });
    target[group.key] = group.repeatable ? items : items[0] ?? {};
  }
}

function legacyPayload(records) {
  const root = {};
  for (const record of records) {
    if (!record.groupPath) {
      for (const fv of record.fieldValues ?? []) {
        root[fv.fieldKey] = fv.value;
      }
      continue;
    }
    const parts = record.groupPath.split(".");
    let cursor = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const p = parts[i];
      cursor[p] ??= {};
      cursor = cursor[p];
    }
    const leaf = parts[parts.length - 1];
    if (record.repeatable !== false) {
      cursor[leaf] ??= [];
      const item = {};
      for (const fv of record.fieldValues ?? []) {
        item[fv.fieldKey] = fv.value;
      }
      cursor[leaf].push(item);
    }
  }
  return root;
}
