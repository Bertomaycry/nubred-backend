import { getTenantDb } from "../../lib/tenant-prisma.js";
import { buildProjectSectionFilterKey } from "../project/storage/keys.js";

const TEXT_FILE = "instructions.txt";
const TEXT_MIME = "text/plain";

function hasText(value) {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Latest usable filter per project + section.
 * An unfinished upload (content still null) does not hide the previous save.
 * An empty latest version means the user cleared the filter.
 */
export function currentProjectFilters(rows) {
  const byProject = new Map();
  for (const row of rows ?? []) {
    const key = `${row.projectId}\0${row.sectionKey}`;
    const list = byProject.get(key) ?? [];
    list.push(row);
    byProject.set(key, list);
  }

  const current = [];
  for (const list of byProject.values()) {
    list.sort((a, b) => b.version - a.version);
    for (const row of list) {
      if (row.content == null && row.storageKey) continue;
      if (hasText(row.content)) current.push(row);
      break;
    }
  }
  return current;
}

async function storageKeyFor(storage, tenant, row) {
  if (row.storageKey) return row.storageKey;
  const key = buildProjectSectionFilterKey({
    projectId: row.projectId,
    sectionKey: row.sectionKey,
    filterId: row.id,
    filename: TEXT_FILE,
  });
  await storage.putObject({
    bucket: tenant.bucketName,
    key,
    body: row.content,
    mimeType: TEXT_MIME,
  });
  return key;
}

async function sizeFor(storage, tenant, row, storageKey) {
  if (row.storageKey) {
    const head = await storage.headObject(tenant.bucketName, storageKey);
    if (head?.sizeBytes) return head.sizeBytes;
  }
  return Buffer.byteLength(row.content ?? "", "utf8");
}

/**
 * Copy each client's current extraction filters into user_filters so the
 * admin User Filter list, preview, promote, and dismiss can use them.
 * A filter the admin already reviewed stays reviewed.
 */
export async function syncProjectUserFilters(prisma, storage) {
  const tenants = await prisma.tenant.findMany({
    select: { id: true, databaseName: true, bucketName: true },
  });

  const activeIds = new Set();
  const knownIds = new Set();

  for (const tenant of tenants) {
    if (!tenant.databaseName || !tenant.bucketName) continue;
    let rows;
    try {
      const db = getTenantDb(tenant);
      rows = await db.projectSectionFilter.findMany({
        orderBy: { version: "desc" },
      });
    } catch (error) {
      console.warn(
        `Could not read project filters for ${tenant.databaseName}: ${error.message}`
      );
      continue;
    }

    for (const row of rows) knownIds.add(row.id);

    for (const row of currentProjectFilters(rows)) {
      activeIds.add(row.id);
      const existing = await prisma.userFilter.findUnique({
        where: { id: row.id },
        select: { id: true },
      });
      if (existing) continue;

      try {
        const storageKey = await storageKeyFor(storage, tenant, row);
        const sizeBytes = await sizeFor(storage, tenant, row, storageKey);
        await prisma.userFilter.create({
          data: {
            id: row.id,
            sectionKey: row.sectionKey,
            tenantId: tenant.id,
            submittedByUserId: row.createdById,
            fileName: row.fileName || TEXT_FILE,
            mimeType: row.mimeType || TEXT_MIME,
            sizeBytes,
            storageKey,
            content: row.content,
            status: "PENDING",
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          },
        });
      } catch (error) {
        if (error?.code === "P2002") continue;
        console.warn(
          `Could not publish project filter ${row.id}: ${error.message}`
        );
      }
    }
  }

  const stale = [...knownIds].filter((id) => !activeIds.has(id));
  if (!stale.length) return;

  await prisma.userFilter.updateMany({
    where: { id: { in: stale }, status: "PENDING" },
    data: { status: "DISMISSED", reviewedAt: new Date() },
  });
}
