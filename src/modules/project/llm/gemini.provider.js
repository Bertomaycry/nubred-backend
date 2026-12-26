import { LLMProvider } from "./provider.js";
import { schemaToGeminiJsonSchema } from "./json-schema.js";
import { GEMINI_MODELS, rpmForModel } from "./section-cache.js";

/**
 * GeminiProvider — wraps the Google Generative AI SDK.
 *
 * Requires env vars:
 *   GEMINI_API_KEY — Google AI Studio / Vertex API key
 *
 * Which model runs is chosen in section-cache.js, not by env.
 * Each model has its own requests-per-minute bucket.
 *
 * IMPORTANT: Do not send real client contracts through the free tier.
 * Free-tier content may be used by Google to improve their models.
 * Use a paid key or the MockProvider for development against real documents.
 * See docs/PROJECT_STRUCTURE.md § LLM Provider.
 */

/** @type {Map<string, { requests: number, windowStart: number, maxPerMinute: number }>} */
const TOKEN_BUCKETS = new Map();

function bucketFor(modelId) {
  let bucket = TOKEN_BUCKETS.get(modelId);
  if (!bucket) {
    bucket = { requests: 0, windowStart: Date.now(), maxPerMinute: rpmForModel(modelId) };
    TOKEN_BUCKETS.set(modelId, bucket);
  }
  return bucket;
}

function releaseRateLimitSlot(modelId) {
  const bucket = TOKEN_BUCKETS.get(modelId);
  if (!bucket) return;
  bucket.requests = Math.max(0, bucket.requests - 1);
}

/**
 * Parse Google's 429 RetryInfo from SDK error text.
 * @param {string} message
 * @returns {number | null} milliseconds
 */
export function parseGeminiRetryAfterMs(message) {
  const retryInMatch = message.match(/retry in ([\d.]+)s/i);
  if (retryInMatch) {
    return Math.ceil(parseFloat(retryInMatch[1]) * 1000) + 1000;
  }

  const retryDelayMatch = message.match(/"retryDelay"\s*:\s*"(\d+)s"/);
  if (retryDelayMatch) {
    return (parseInt(retryDelayMatch[1], 10) + 1) * 1000;
  }

  return null;
}

export function isGeminiSchemaConstraintError(err) {
  const message = err?.message || String(err);
  return /too many states|constraint that has too many states|schema produces a constraint|response_schema|property is not defined/i.test(
    message
  );
}

/**
 * Convert Google quota / 429 errors into RATE_LIMIT for the job worker.
 * @param {unknown} err
 * @returns {Error}
 */
export function normalizeGeminiError(err) {
  const message = err?.message || String(err);
  if (isGeminiSchemaConstraintError(err) || err?.code === "SCHEMA_CONSTRAINT") {
    return Object.assign(
      new Error(
        "The extraction schema was rejected by the model. Nothing was saved for this section."
      ),
      { code: "SCHEMA_CONSTRAINT", eval: err?.eval }
    );
  }
  const isUnavailable =
    message.includes("503") ||
    message.includes("Service Unavailable") ||
    message.includes("high demand");
  const isQuota =
    message.includes("429") ||
    message.includes("Too Many Requests") ||
    message.includes("quota") ||
    message.includes("Quota exceeded");

  if (!isUnavailable && !isQuota) {
    return err instanceof Error ? err : new Error(message);
  }

  const retryAfterMs = parseGeminiRetryAfterMs(message) ?? (isUnavailable ? 30_000 : 25_000);
  const summary = isUnavailable
    ? "The extraction model is temporarily unavailable. Nothing was saved for this section. Try again in a few minutes."
    : "The extraction model quota was reached. Nothing was saved for this section. Wait a minute and try again.";

  return Object.assign(new Error(summary), {
    code: "RATE_LIMIT",
    retryAfterMs,
    eval: err?.eval,
  });
}

async function acquireRateSlot(modelId) {
  const bucket = bucketFor(modelId);
  const now = Date.now();
  if (now - bucket.windowStart > 60_000) {
    bucket.requests = 0;
    bucket.windowStart = now;
  }

  if (bucket.requests >= bucket.maxPerMinute) {
    const waitMs = 60_000 - (now - bucket.windowStart);
    throw Object.assign(
      new Error(`Gemini rate limit reached. Retry after ${Math.ceil(waitMs / 1000)}s.`),
      { code: "RATE_LIMIT", retryAfterMs: waitMs }
    );
  }

  bucket.requests++;
}

export class GeminiProvider extends LLMProvider {
  constructor() {
    super();
    if (!process.env.GEMINI_API_KEY?.trim()) {
      throw new Error(
        "GEMINI_API_KEY environment variable is not set. " +
          "Set NUBRED_LLM_PROVIDER=mock for development without an API key."
      );
    }
    this._apiKey = process.env.GEMINI_API_KEY.trim();
    this._modelId = GEMINI_MODELS.flashLite;
  }

  async _getClient() {
    if (!this._sdk) {
      const { GoogleGenerativeAI } = await import("@google/generative-ai");
      this._sdk = new GoogleGenerativeAI(this._apiKey);
    }
    return this._sdk;
  }

  async extract({ systemPrompt, promptHash, userContent, schema, modelId }) {
    const activeModel = (modelId ?? this._modelId).trim() || this._modelId;
    await acquireRateSlot(activeModel);

    try {
      const sdk = await this._getClient();
      const jsonSchema = schemaToGeminiJsonSchema(schema);

      const generate = async (withSchema) => {
        const model = sdk.getGenerativeModel({
          model: activeModel,
          systemInstruction: systemPrompt,
          generationConfig: {
            responseMimeType: "application/json",
            ...(withSchema ? { responseSchema: jsonSchema } : {}),
            temperature: 0.1,
            maxOutputTokens: 32768,
          },
        });
        return model.generateContent(userContent);
      };

      let result;
      try {
        result = await generate(true);
      } catch (schemaErr) {
        if (!isGeminiSchemaConstraintError(schemaErr)) throw schemaErr;
        await acquireRateSlot(activeModel);
        result = await generate(false);
      }
      const response = result.response;
      const finishReason = response.candidates?.[0]?.finishReason ?? null;
      const usageMeta = response.usageMetadata ?? {};
      const usage = {
        inputTokens: usageMeta.promptTokenCount ?? 0,
        outputTokens: usageMeta.candidatesTokenCount ?? 0,
        cachedInputTokens: usageMeta.cachedContentTokenCount ?? 0,
      };
      if (finishReason === "MAX_TOKENS") {
        const error = new Error(
          "The extraction model hit the output limit. Nothing was saved for this part."
        );
        error.eval = { rawText: null, finishReason, usage, modelId: activeModel };
        throw error;
      }
      let text = "";
      try {
        text = response.text();
      } catch (textErr) {
        const error = textErr instanceof Error ? textErr : new Error(String(textErr));
        error.eval = { rawText: "", finishReason, usage, modelId: activeModel };
        throw error;
      }

      let data;
      try {
        data = JSON.parse(text);
      } catch {
        const error = new Error(
          `Gemini returned non-JSON response for model ${activeModel}. ` +
            `First 200 chars: ${text.slice(0, 200)}`
        );
        error.eval = { rawText: text, finishReason, usage, modelId: activeModel };
        throw error;
      }

      return {
        data,
        rawText: text,
        finishReason,
        usage,
        promptHash,
        modelId: activeModel,
      };
    } catch (err) {
      if (err && typeof err === "object" && !err.eval) {
        err.eval = { rawText: null, finishReason: null, usage: null, modelId: activeModel };
      }
      if (!err.message?.startsWith("Gemini returned non-JSON")) {
        releaseRateLimitSlot(activeModel);
      }
      throw normalizeGeminiError(err);
    }
  }

  async chat({ systemPrompt, history, userMessage }) {
    await acquireRateSlot(this._modelId);

    try {
      const sdk = await this._getClient();

      const model = sdk.getGenerativeModel({
        model: this._modelId,
        systemInstruction: systemPrompt,
        generationConfig: {
          temperature: 0.3,
          maxOutputTokens: 2048,
        },
      });

      const chat = model.startChat({
        history: history.map((msg) => ({
          role: msg.role === "model" ? "model" : "user",
          parts: [{ text: msg.content }],
        })),
      });

      const result = await chat.sendMessage(userMessage);
      const response = result.response;
      const usage = response.usageMetadata ?? {};

      return {
        text: response.text(),
        usage: {
          inputTokens: usage.promptTokenCount ?? 0,
          outputTokens: usage.candidatesTokenCount ?? 0,
        },
      };
    } catch (err) {
      releaseRateLimitSlot(this._modelId);
      throw normalizeGeminiError(err);
    }
  }
}
