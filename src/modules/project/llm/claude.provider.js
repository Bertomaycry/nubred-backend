import { LLMProvider } from "./provider.js";
import { schemaToClaudeJsonSchema } from "./json-schema.js";
import { CLAUDE_MODELS, rpmForModel } from "./section-cache.js";

/**
 * ClaudeProvider — Anthropic Messages API.
 *
 * Requires ANTHROPIC_API_KEY.
 * Model ids come from section-cache.js.
 * Haiku 5.5 rejects temperature and assistant prefill.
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
      new Error(`Claude rate limit reached. Retry after ${Math.ceil(waitMs / 1000)}s.`),
      { code: "RATE_LIMIT", retryAfterMs: waitMs }
    );
  }
  bucket.requests++;
}

export function isClaudeSchemaError(err) {
  const message = err?.message || String(err);
  return /too complex|schema is too complex|compiled grammar is too large|output_config|json_schema|invalid schema/i.test(
    message
  );
}

function retryAfterMs(err) {
  const header = err?.headers?.["retry-after"] ?? err?.headers?.get?.("retry-after");
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds > 0) return Math.ceil(seconds * 1000);
  return 25_000;
}

export function normalizeClaudeError(err) {
  const message = err?.message || String(err);
  const status = err?.status ?? err?.statusCode;
  if (isClaudeSchemaError(err) || err?.code === "SCHEMA_CONSTRAINT") {
    return Object.assign(
      new Error("The extraction schema was rejected by the model. Nothing was saved for this section."),
      { code: "SCHEMA_CONSTRAINT", eval: err?.eval }
    );
  }
  const isUnavailable = status === 503 || status === 529 || /overloaded|unavailable/i.test(message);
  const isQuota = status === 429 || /rate limit|too many requests/i.test(message);
  if (!isUnavailable && !isQuota) {
    return err instanceof Error ? err : new Error(message);
  }
  const summary = isUnavailable
    ? "The extraction model is temporarily unavailable. Nothing was saved for this section. Try again in a few minutes."
    : "The extraction model quota was reached. Nothing was saved for this section. Wait a minute and try again.";
  return Object.assign(new Error(summary), {
    code: "RATE_LIMIT",
    retryAfterMs: retryAfterMs(err),
    eval: err?.eval,
  });
}

function textFromMessage(message) {
  return (message?.content ?? [])
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("")
    .trim();
}

function parseJsonText(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return JSON.parse(fenced ? fenced[1] : text);
}

function claudeMessages(history, userMessage) {
  const turns = [
    ...(history ?? []).map((turn) => ({
      role: turn.role === "model" || turn.role === "assistant" ? "assistant" : "user",
      content: String(turn.content ?? ""),
    })),
    { role: "user", content: userMessage },
  ].filter((turn) => turn.content);

  const merged = [];
  for (const turn of turns) {
    const last = merged[merged.length - 1];
    if (last && last.role === turn.role) last.content += `\n\n${turn.content}`;
    else merged.push({ ...turn });
  }
  if (merged[0]?.role === "assistant") {
    merged.unshift({ role: "user", content: "Continue." });
  }
  return merged;
}

function usageFrom(message) {
  const usage = message?.usage ?? {};
  return {
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
    cachedInputTokens: usage.cache_read_input_tokens ?? 0,
    cacheCreationTokens: usage.cache_creation_input_tokens ?? 0,
  };
}

/** Haiku 5.5 caches a prefix only when it is long enough. Below this, send the text uncached. */
const MIN_CACHE_CHARS = 16_000;

export function assertHaikuModel(modelId) {
  const id = String(modelId ?? "").trim();
  if (!/haiku/i.test(id) || /opus|sonnet/i.test(id)) {
    throw new Error(`Only Claude Haiku is allowed. Refusing model "${id}".`);
  }
}

function userMessageContent(userContent, cacheDocument) {
  if (!cacheDocument) return userContent;
  const documentBlock = { type: "text", text: cacheDocument };
  if (cacheDocument.length >= MIN_CACHE_CHARS) {
    documentBlock.cache_control = { type: "ephemeral" };
  }
  return [documentBlock, { type: "text", text: userContent }];
}

export class ClaudeProvider extends LLMProvider {
  constructor() {
    super();
    if (!process.env.ANTHROPIC_API_KEY?.trim()) {
      throw new Error(
        "ANTHROPIC_API_KEY environment variable is not set. " +
          "Set NUBRED_LLM_PROVIDER=gemini for local Gemini, or mock without a key."
      );
    }
    this._apiKey = process.env.ANTHROPIC_API_KEY.trim();
    this._modelId = CLAUDE_MODELS.haiku;
  }

  async _getClient() {
    if (!this._sdk) {
      const { default: Anthropic } = await import("@anthropic-ai/sdk");
      this._sdk = new Anthropic({ apiKey: this._apiKey });
    }
    return this._sdk;
  }

  async extract({ systemPrompt, promptHash, userContent, schema, modelId, cacheDocument }) {
    const activeModel = (modelId ?? this._modelId).trim() || this._modelId;
    assertHaikuModel(activeModel);
    await acquireRateSlot(activeModel);
    try {
      const client = await this._getClient();
      const jsonSchema = schema ? schemaToClaudeJsonSchema(schema) : null;
      const message = await client.messages
        .stream({
          model: activeModel,
          max_tokens: 32768,
          system: systemPrompt,
          messages: [{ role: "user", content: userMessageContent(userContent, cacheDocument) }],
          ...(jsonSchema
            ? { output_config: { format: { type: "json_schema", schema: jsonSchema } } }
            : {}),
        })
        .finalMessage();

      const finishReason = message.stop_reason ?? null;
      const usage = usageFrom(message);
      const text = textFromMessage(message);
      if (finishReason === "max_tokens") {
        const error = new Error(
          "The extraction model hit the output limit. Nothing was saved for this part."
        );
        error.eval = { rawText: text || null, finishReason, usage, modelId: activeModel };
        throw error;
      }

      let data;
      try {
        data = parseJsonText(text);
      } catch {
        const error = new Error(
          `Claude returned non-JSON response for model ${activeModel}. ` +
            `First 200 chars: ${text.slice(0, 200)}`
        );
        error.eval = { rawText: text, finishReason, usage, modelId: activeModel };
        throw error;
      }

      return { data, rawText: text, finishReason, usage, promptHash, modelId: activeModel };
    } catch (err) {
      if (err && typeof err === "object" && !err.eval) {
        err.eval = { rawText: null, finishReason: null, usage: null, modelId: activeModel };
      }
      if (!err.message?.startsWith("Claude returned non-JSON")) {
        releaseRateLimitSlot(activeModel);
      }
      throw normalizeClaudeError(err);
    }
  }

  async chat({ systemPrompt, history, userMessage }) {
    assertHaikuModel(this._modelId);
    await acquireRateSlot(this._modelId);
    try {
      const client = await this._getClient();
      const messages = claudeMessages(history, userMessage);
      const message = await client.messages.create({
        model: this._modelId,
        max_tokens: 2048,
        system: systemPrompt,
        messages,
      });
      return { text: textFromMessage(message), usage: usageFrom(message) };
    } catch (err) {
      releaseRateLimitSlot(this._modelId);
      throw normalizeClaudeError(err);
    }
  }
}
