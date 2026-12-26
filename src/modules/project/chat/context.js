import { assembleCorpus, pipelineDocumentWhere } from "../extraction/corpus.js";
import { composeChatSystemPrompt } from "../prompt/compose.js";
import { requireSectionKey, loadSectionEvidence } from "../review/load.js";
import { listSectionRecords } from "../field-store/repository.js";
import { recordsToPayload } from "../field-store/payload.js";
import { resolveFieldTarget } from "./field-target.js";
import { DOWNSTREAM_WARNING } from "./intents.js";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

export const CHAT_CORPUS_MAX_CHARS = 80_000;
export const PAYLOAD_CONTEXT_MAX_CHARS = 16_000;

export async function loadChatContext({
  db,
  projectId,
  sectionKey,
  fieldPath,
  recordId,
  fieldKey,
  documentIds,
}) {
  const section = requireSectionKey(sectionKey);
  const [state, records] = await Promise.all([
    db.sectionState.findUnique({
      where: { projectId_sectionKey: { projectId, sectionKey } },
    }),
    listSectionRecords(db, projectId, sectionKey),
  ]);

  const reviewable =
    state?.status === "TO_REVIEW" ||
    state?.status === "CONFIRMED" ||
    records.length > 0;
  const row = {
    id: `${projectId}:${sectionKey}`,
    sectionKey,
    status: reviewable ? "SUCCEEDED" : state?.status ?? "QUEUED",
    payload: reviewable ? recordsToPayload(records, section) : null,
    fieldMeta: {},
    reviewState: state?.reviewState ?? {},
    updatedAt: state?.updatedAt ?? null,
  };

  const pipelineDocs = await db.document.findMany({
    where: pipelineDocumentWhere(projectId),
    include: { pages: { orderBy: { pageNumber: "asc" } } },
    orderBy: { createdAt: "asc" },
  });

  const chatbotDocs = await db.document.findMany({
    where: {
      projectId,
      status: "READY",
      origin: "CHATBOT",
      sectionKey,
    },
    include: { pages: { orderBy: { pageNumber: "asc" } } },
    orderBy: { createdAt: "asc" },
  });

  let scopedDocs = [];
  if (Array.isArray(documentIds) && documentIds.length > 0) {
    scopedDocs = await db.document.findMany({
      where: { id: { in: documentIds }, projectId },
      include: { pages: { orderBy: { pageNumber: "asc" } } },
    });
    if (scopedDocs.length !== documentIds.length) {
      throw Object.assign(
        new Error("One or more documentIds do not belong to this project."),
        { code: 400 }
      );
    }
    const notReady = scopedDocs.filter((doc) => doc.status !== "READY");
    if (notReady.length) {
      throw Object.assign(
        new Error(
          "Chatbot documents must finish text extraction (status READY) before they can be used in chat. Poll GET .../documents/:id."
        ),
        { code: 409 }
      );
    }
    const wrongScope = scopedDocs.filter(
      (doc) => doc.origin !== "CHATBOT" || doc.sectionKey !== sectionKey
    );
    if (wrongScope.length) {
      throw Object.assign(
        new Error(
          'Chat attachments must be uploaded with origin CHATBOT for this sectionKey. Use init-upload with origin: "CHATBOT" and sectionKey set to the active section.'
        ),
        { code: 400 }
      );
    }
  }

  let evidence = await loadSectionEvidence(db, projectId, sectionKey);
  evidence = filterEvidence(evidence, section, records, { fieldPath, recordId, fieldKey });

  const rolePath = join(__dirname, "../sections", sectionKey, "prompts", "00-role.md");
  let systemPrompt;
  try {
    systemPrompt = composeChatSystemPrompt(rolePath);
  } catch {
    const corePath = join(__dirname, "../prompt/core-rules.md");
    systemPrompt = composeChatSystemPrompt(corePath);
  }

  return {
    db,
    section,
    state,
    row,
    records,
    pipelineDocs,
    chatbotDocs,
    scopedDocs,
    evidence,
    systemPrompt,
  };
}

function filterEvidence(evidence, section, records, { fieldPath, recordId, fieldKey }) {
  if (recordId && fieldKey) {
    return evidence.filter((item) => item.recordId === recordId && item.fieldKey === fieldKey);
  }
  if (!fieldPath && !fieldKey) return evidence;

  try {
    const target = resolveFieldTarget(section, records, { fieldPath, recordId, fieldKey });
    if (target.recordId) {
      return evidence.filter(
        (item) => item.recordId === target.recordId && item.fieldKey === target.fieldKey
      );
    }
    return evidence.filter((item) => item.fieldKey === target.fieldKey);
  } catch {
    if (fieldKey) return evidence.filter((item) => item.fieldKey === fieldKey);
    return evidence;
  }
}

export function buildCorpusText(documents, relevantDocTypes) {
  return assembleCorpus(documents, relevantDocTypes ?? [], {
    maxChars: CHAT_CORPUS_MAX_CHARS,
  });
}

export function compactPayload(records) {
  const json = JSON.stringify(records, null, 2);
  if (json.length <= PAYLOAD_CONTEXT_MAX_CHARS) return json;
  return `${json.slice(0, PAYLOAD_CONTEXT_MAX_CHARS)}\n… [truncated]`;
}

export async function downstreamWarning(db, projectId, sectionKey) {
  const state = await db.sectionState.findUnique({
    where: { projectId_sectionKey: { projectId, sectionKey } },
  });
  if (!state?.upstreamChangedAt) return null;
  return DOWNSTREAM_WARNING;
}

export function normalizeHistory(history) {
  if (!Array.isArray(history)) return [];
  return history
    .filter((m) => m && typeof m.content === "string")
    .map((m) => ({
      role: m.role === "model" ? "model" : "user",
      content: m.content,
    }))
    .slice(-20);
}

export function mapDocumentName(documents, documentName) {
  const key = String(documentName ?? "").toLowerCase();
  return (documents ?? []).find(
    (d) => d.originalFilename.toLowerCase() === key
  );
}

export function formatEvidence(evidence) {
  return (evidence ?? [])
    .slice(0, 40)
    .map(
      (e) =>
        `- ${e.documentName}${e.page ? ` p.${e.page}` : ""}: ${String(e.quote).slice(0, 200)}`
    )
    .join("\n");
}
