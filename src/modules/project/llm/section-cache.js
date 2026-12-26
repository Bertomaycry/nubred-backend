import { composeCachedPrefix } from "../prompt/compose.js";

/** @type {Map<string, { hash: string, content: string }>} */
const prefixByKey = new Map();

/**
 * In-process prefix cache keyed by section + masterHash.
 */
export function getSectionPromptPrefix(sectionKey, masterContent, masterHash) {
  const key = `${sectionKey}:${masterHash}`;
  const hit = prefixByKey.get(key);
  if (hit) return hit;
  const built = composeCachedPrefix({ masterContent, masterHash });
  const payload = { hash: built.hash, content: built.content };
  prefixByKey.set(key, payload);
  return payload;
}

/** Production model. Env does not override the id. */
export const CLAUDE_MODELS = {
  haiku: "claude-haiku-5-5",
};

/** Local Gemini ids. Used only when NUBRED_LLM_PROVIDER=gemini. */
export const GEMINI_MODELS = {
  flashLite: "gemini-3.5-flash-lite",
  hydrogen: "gemini-4-hydrogen",
};

const RPM_BY_MODEL = {
  [CLAUDE_MODELS.haiku]: 50,
  [GEMINI_MODELS.flashLite]: 12,
  [GEMINI_MODELS.hydrogen]: 4,
};

const GEMINI_SECTION_MODELS = {
  contract: GEMINI_MODELS.flashLite,
  protocol: GEMINI_MODELS.hydrogen,
};

/** Unset provider means Claude. Local Gemini is an explicit env override. */
export function activeLlmProvider() {
  return (process.env.NUBRED_LLM_PROVIDER ?? "claude").trim().toLowerCase();
}

export function modelForSection(sectionKey) {
  if (activeLlmProvider() === "gemini") {
    return GEMINI_SECTION_MODELS[sectionKey] ?? GEMINI_MODELS.flashLite;
  }
  return CLAUDE_MODELS.haiku;
}

export function modelForStep(stepKind) {
  return modelForSection(stepKind);
}

export function rpmForModel(modelId) {
  return RPM_BY_MODEL[modelId] ?? RPM_BY_MODEL[CLAUDE_MODELS.haiku];
}
