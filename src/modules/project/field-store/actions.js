import { TenantPrisma } from "../../../lib/tenant-prisma.js";
import { markUpstreamChanged } from "../extraction/derive-engine.js";

const MISSING_SNAPSHOT = {
  absent: true,
  value: null,
  status: "NOT_FOUND",
  confidence: "PROVISIONAL",
  review: "PENDING",
  reviewedById: null,
  reviewedAt: null,
  candidates: [],
};

function snapshotOf(field) {
  if (!field) return { ...MISSING_SNAPSHOT, candidates: [] };
  return {
    absent: false,
    value: field.value ?? null,
    status: field.status,
    confidence: field.confidence,
    review: field.review,
    reviewedById: field.reviewedById ?? null,
    reviewedAt: field.reviewedAt ? field.reviewedAt.toISOString() : null,
    candidates: (field.candidates ?? []).map((candidate) => ({
      id: candidate.id,
      state: candidate.state,
    })),
  };
}

/** Keep the state from before this review action so Undo can restore it. */
async function rememberUndoState(db, recordId, fieldKey) {
  const field = await db.fieldValue.findUnique({
    where: { recordId_fieldKey: { recordId, fieldKey } },
    include: { candidates: true },
  });
  if (field?.undoState && field.review !== "PENDING") return field;
  if (!field) return null;
  await db.fieldValue.update({
    where: { id: field.id },
    data: { undoState: snapshotOf(field) },
  });
  return field;
}

async function storeUndoState(db, fieldId, snapshot) {
  await db.fieldValue.update({
    where: { id: fieldId },
    data: { undoState: snapshot },
  });
}

export async function acceptField(db, { recordId, fieldKey, userId }) {
  await rememberUndoState(db, recordId, fieldKey);
  return db.fieldValue.update({
    where: { recordId_fieldKey: { recordId, fieldKey } },
    data: {
      review: "ACCEPTED",
      confidence: "CONFIRMED",
      reviewedById: userId,
      reviewedAt: new Date(),
    },
  });
}

export async function editField(
  db,
  { projectId, sectionKey, recordId, fieldKey, value, userId, reason, source = "VM_MANUAL" }
) {
  const existing = await rememberUndoState(db, recordId, fieldKey);

  await db.fieldOverride.create({
    data: {
      projectId,
      sectionKey,
      fieldPath: `${recordId}.${fieldKey}`,
      recordId,
      fieldKey,
      previousValue: existing?.value ?? null,
      newValue: value,
      source,
      reason,
      overriddenById: userId,
    },
  });

  const data = {
    value,
    status: "FOUND",
    review: "EDITED",
    confidence: "CONFIRMED",
    reviewedById: userId,
    reviewedAt: new Date(),
  };
  const saved = await db.fieldValue.upsert({
    where: { recordId_fieldKey: { recordId, fieldKey } },
    create: { recordId, fieldKey, ...data },
    update: data,
  });
  if (!existing) await storeUndoState(db, saved.id, snapshotOf(null));
  return saved;
}

export async function gapField(db, { recordId, fieldKey, userId }) {
  const existing = await rememberUndoState(db, recordId, fieldKey);
  const data = {
    review: "GAP",
    reviewedById: userId,
    reviewedAt: new Date(),
  };
  const saved = await db.fieldValue.upsert({
    where: { recordId_fieldKey: { recordId, fieldKey } },
    create: { recordId, fieldKey, value: null, status: "NOT_FOUND", ...data },
    update: data,
  });
  if (!existing) await storeUndoState(db, saved.id, snapshotOf(null));
  return saved;
}

export async function chooseCandidate(db, { candidateId, userId }) {
  const candidate = await db.fieldCandidate.findUnique({
    where: { id: candidateId },
    include: { fieldValue: true },
  });
  if (!candidate) throw Object.assign(new Error("Candidate not found."), { code: 404 });

  await rememberUndoState(db, candidate.fieldValue.recordId, candidate.fieldValue.fieldKey);

  await db.fieldCandidate.updateMany({
    where: { fieldValueId: candidate.fieldValueId, state: "OPEN" },
    data: { state: "REJECTED" },
  });

  await db.fieldCandidate.update({
    where: { id: candidate.id },
    data: { state: "CHOSEN" },
  });

  return db.fieldValue.update({
    where: { id: candidate.fieldValueId },
    data: {
      value: candidate.value,
      status: "FOUND",
      confidence: candidate.confidence,
      review: "ACCEPTED",
      reviewedById: userId,
      reviewedAt: new Date(),
    },
  });
}

export async function undoField(db, { recordId, fieldKey }) {
  const field = await db.fieldValue.findUnique({
    where: { recordId_fieldKey: { recordId, fieldKey } },
  });
  if (!field) {
    throw Object.assign(new Error("Field not found. Use recordId and fieldKey from GET section."), {
      code: "P2025",
    });
  }

  const snapshot = field.undoState && typeof field.undoState === "object" ? field.undoState : null;
  if (snapshot) {
    for (const candidate of snapshot.candidates ?? []) {
      if (!candidate?.id || !candidate?.state) continue;
      await db.fieldCandidate.update({
        where: { id: candidate.id },
        data: { state: candidate.state },
      });
    }
    return db.fieldValue.update({
      where: { id: field.id },
      data: {
        value: snapshot.absent ? null : (snapshot.value ?? null),
        status: snapshot.status ?? "NOT_FOUND",
        confidence: snapshot.confidence ?? "PROVISIONAL",
        review: snapshot.review ?? "PENDING",
        reviewedById: snapshot.reviewedById ?? null,
        reviewedAt: snapshot.reviewedAt ? new Date(snapshot.reviewedAt) : null,
        undoState: TenantPrisma.DbNull,
      },
    });
  }

  // Rows reviewed before undo snapshots existed: restore the last edited value when we have it.
  if (field.review === "EDITED") {
    const override = await db.fieldOverride.findFirst({
      where: { recordId, fieldKey },
      orderBy: { createdAt: "desc" },
    });
    if (override) {
      const previousValue = override.previousValue ?? null;
      return db.fieldValue.update({
        where: { id: field.id },
        data: {
          value: previousValue,
          status: previousValue == null ? "NOT_FOUND" : "FOUND",
          confidence: previousValue == null ? "PROVISIONAL" : field.confidence,
          review: "PENDING",
          reviewedById: null,
          reviewedAt: null,
        },
      });
    }
  }

  return db.fieldValue.update({
    where: { id: field.id },
    data: { review: "PENDING", reviewedById: null, reviewedAt: null },
  });
}

export async function addRecord(db, { projectId, sectionKey, groupPath, parentRecordId }) {
  const max = await db.sectionRecord.aggregate({
    where: { projectId, sectionKey, groupPath },
    _max: { sortOrder: true },
  });
  return db.sectionRecord.create({
    data: {
      projectId,
      sectionKey,
      groupPath,
      parentRecordId: parentRecordId ?? null,
      sortOrder: (max._max.sortOrder ?? 0) + 1,
      origin: "VM",
    },
  });
}

export async function softDeleteRecord(db, recordId) {
  return db.sectionRecord.update({
    where: { id: recordId },
    data: { deletedAt: new Date() },
  });
}

/** Soft-delete a row and every live child row under it. */
export async function softDeleteRecordTree(db, recordId) {
  const children = await db.sectionRecord.findMany({
    where: { parentRecordId: recordId, deletedAt: null },
    select: { id: true },
  });
  for (const child of children) {
    await softDeleteRecordTree(db, child.id);
  }
  return softDeleteRecord(db, recordId);
}

export async function confirmSection(db, { projectId, sectionKey, userId }) {
  const row = await db.sectionState.update({
    where: { projectId_sectionKey: { projectId, sectionKey } },
    data: {
      status: "CONFIRMED",
      confirmedById: userId,
      confirmedAt: new Date(),
    },
  });
  await markUpstreamChanged(db, projectId, sectionKey);
  return row;
}