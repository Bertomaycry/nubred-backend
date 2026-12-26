import { loadEnabledModules } from "../../../middlewares/tenant.middleware.js";
import { enabledSectionKeys } from "../access/section-modules.js";
import { confirmSection } from "../field-store/actions.js";
import { getSection } from "../sections/registry.js";
import { getSectionReview } from "./get-section.js";

export async function confirmSectionReview(db, projectId, sectionKey, userId, tenantId) {
  const review = await getSectionReview(db, projectId, sectionKey);
  if (!review.rules?.canConfirm) {
    throw Object.assign(
      new Error("Section cannot be confirmed until blocking rules pass."),
      { code: 409, rules: review.rules }
    );
  }

  if (sectionKey === "project_overview") {
    await requireEnabledSectionsConfirmed(db, projectId, tenantId);
  }

  await confirmSection(db, { projectId, sectionKey, userId });

  if (sectionKey === "project_overview") {
    await db.project.update({
      where: { id: projectId },
      data: { status: "ACTIVE" },
    });
  }

  return getSectionReview(db, projectId, sectionKey);
}

async function requireEnabledSectionsConfirmed(db, projectId, tenantId) {
  const enabled = enabledSectionKeys(await loadEnabledModules(tenantId)).filter(
    (key) => key !== "project_overview"
  );
  const states = await db.sectionState.findMany({
    where: { projectId, sectionKey: { in: enabled } },
    select: { sectionKey: true, status: true },
  });
  const confirmed = new Set(
    states.filter((row) => row.status === "CONFIRMED").map((row) => row.sectionKey)
  );
  const open = enabled.filter((key) => !confirmed.has(key));
  if (!open.length) return;

  const labels = open.map((key) => getSection(key).label).join(", ");
  throw Object.assign(
    new Error(`Confirm every enabled section before creating the project. Still open: ${labels}.`),
    { code: 409 }
  );
}