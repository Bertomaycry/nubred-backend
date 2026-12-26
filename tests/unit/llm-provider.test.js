import {
  CLAUDE_MODELS,
  GEMINI_MODELS,
  modelForSection,
  modelForStep,
} from "../../src/modules/project/llm/section-cache.js";

describe("model selection follows the active provider", () => {
  const previous = process.env.NUBRED_LLM_PROVIDER;

  afterEach(() => {
    if (previous === undefined) delete process.env.NUBRED_LLM_PROVIDER;
    else process.env.NUBRED_LLM_PROVIDER = previous;
  });

  test("unset provider uses Claude Haiku for every section", () => {
    delete process.env.NUBRED_LLM_PROVIDER;
    expect(modelForSection("contract")).toBe(CLAUDE_MODELS.haiku);
    expect(modelForSection("protocol")).toBe(CLAUDE_MODELS.haiku);
    expect(modelForStep("triage")).toBe(CLAUDE_MODELS.haiku);
  });

  test("gemini keeps the local model split", () => {
    process.env.NUBRED_LLM_PROVIDER = "gemini";
    expect(modelForSection("contract")).toBe(GEMINI_MODELS.flashLite);
    expect(modelForSection("protocol")).toBe(GEMINI_MODELS.hydrogen);
    expect(modelForSection("quarantine")).toBe(GEMINI_MODELS.flashLite);
  });
});
