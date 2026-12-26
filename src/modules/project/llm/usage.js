import prisma from "../../../lib/prisma.js";
import { AI_MODULE_IDS } from "../../client/modules.js";
import { creditsFor } from "../../client/usage.js";
import { READING_ORDER } from "../sections/field-tree/types.js";

/** Project-creation calls that bill the user who triggered them. */
const PROJECT_AI_MODULES = new Set([...READING_ORDER, "document_triage"]);

function isBillableModule(moduleId) {
  return AI_MODULE_IDS.includes(moduleId) || PROJECT_AI_MODULES.has(moduleId);
}

/**
 * Write one ai_usage_events row after the provider returned a billable response.
 * The tenant user is the logged-in member who started the call, never a body field.
 *
 * `requestId` is unique per provider call; a retry of the same call is a no-op.
 * A call that throws before a response writes nothing.
 *
 * @param {{
 *   tenantId: string,
 *   tenantUserId: string,
 *   moduleId: string,
 *   promptTokens?: number | null,
 *   completionTokens?: number | null,
 *   requestId: string,
 * }} params
 * @returns {Promise<{ recorded: boolean, credits: number }>}
 */
export async function recordAiUsage({
  tenantId,
  tenantUserId,
  moduleId,
  promptTokens,
  completionTokens,
  requestId,
}) {
  if (!isBillableModule(moduleId)) {
    throw new Error(`"${moduleId}" is not an AI module; it never writes credits.`);
  }
  if (!requestId) throw new Error("requestId is required.");

  const credits = creditsFor({ promptTokens, completionTokens });

  const result = await prisma.aiUsageEvent.createMany({
    data: [
      {
        tenantId,
        tenantUserId,
        moduleId,
        credits,
        promptTokens: promptTokens ?? null,
        completionTokens: completionTokens ?? null,
        requestId,
      },
    ],
    skipDuplicates: true,
  });

  return { recorded: result.count === 1, credits };
}

/**
 * Same write as recordAiUsage, but a missing user or a storage error does not
 * fail the extraction or chat that just succeeded.
 */
export async function recordBillableCall(params) {
  if (!params?.tenantId || !params?.tenantUserId) {
    return { recorded: false, credits: 0 };
  }
  try {
    return await recordAiUsage(params);
  } catch (error) {
    console.warn(`AI usage was not recorded: ${error.message}`);
    return { recorded: false, credits: 0 };
  }
}
