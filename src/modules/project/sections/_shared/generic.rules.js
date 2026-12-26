/**
 * Count unreviewed (review === "PENDING") non-read-only fields in a v2 section payload.
 */
export function countPendingReviews(extraction) {
  const counts = { pendingConflict: 0, pendingMissing: 0, pendingAccept: 0 };
  for (const record of extraction?.records ?? []) {
    if (record.placeholder) continue;
    for (const field of record.fields ?? []) {
      if (field.readOnly || field.badge === "READ_ONLY") continue;
      if (field.status === "NOT_APPLICABLE" && field.review !== "GAP") continue;
      if (field.review !== "PENDING") continue;
      if (field.badge === "CONFLICT") counts.pendingConflict += 1;
      else if (field.badge === "MISSING") counts.pendingMissing += 1;
      else counts.pendingAccept += 1;
    }
  }
  return counts;
}

/**
 * Blocking rules enforced on every v2 field-store section before confirmation.
 */
export const fieldStoreBlockingRules = [
  {
    id: "unresolved_conflicts",
    message: "Resolve or mark as gap all conflicting fields before confirming.",
    when: ({ reviewCounts }) => (reviewCounts?.pendingConflict ?? 0) > 0,
  },
  {
    id: "unresolved_missing",
    message: "Fill or mark as gap all missing fields before confirming.",
    when: ({ reviewCounts }) => (reviewCounts?.pendingMissing ?? 0) > 0,
  },
  {
    id: "unaccepted_fields",
    message: "Accept all valid and provisional fields before confirming.",
    when: ({ reviewCounts }) => (reviewCounts?.pendingAccept ?? 0) > 0,
  },
];

/**
 * Default confirmation rules for v2 field-store sections.
 */
export const genericSectionRules = {
  blocking: [...fieldStoreBlockingRules],
  warnings: [],
  reviewTabs: [{ id: "gaps", label: "Gaps" }],
};