import { AppError, badRequest, unavailable } from '../shared/errors/app-error.js';

const GEMINI_STUDIO_ORIGIN = 'https://generativelanguage.googleapis.com';
export const AI_MAX_REPLY_LENGTH = 8000;

export function resolveGeminiUrl({ model, baseUrl }) {
  const encodedModel = encodeURIComponent(model);
  const origin = baseUrl || GEMINI_STUDIO_ORIGIN;
  const useVertexExpress = new URL(origin).hostname === 'aiplatform.googleapis.com';
  const path = useVertexExpress
    ? `/v1/publishers/google/models/${encodedModel}:generateContent`
    : `/v1beta/models/${encodedModel}:generateContent`;
  return new URL(path, origin);
}

function extractReplyText(result, maxLength = AI_MAX_REPLY_LENGTH) {
  const blockReason = result?.promptFeedback?.blockReason;
  if (blockReason) {
    throw badRequest('Your message could not be processed due to safety guidelines. Please rephrase.');
  }
  const candidate = Array.isArray(result?.candidates) ? result.candidates[0] : null;
  if (!candidate) {
    throw unavailable('AI service returned an empty result. Please try again.');
  }
  if (candidate.finishReason === 'SAFETY' || candidate.finishReason === 'PROHIBITED_CONTENT') {
    throw badRequest('Your message could not be processed due to safety guidelines. Please rephrase.');
  }
  const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
  // Gemini 2.5 thinking models may emit internal reasoning parts marked `thought: true`; exclude them.
  const text = parts
    .filter((part) => typeof part?.text === 'string' && !part.thought)
    .map((part) => part.text)
    .join('')
    .trim();
  if (!text) {
    throw unavailable('AI service returned an empty response. Please try again.');
  }
  return text.slice(0, maxLength);
}

function toIntOrNull(value) {
  return Number.isInteger(value) && value >= 0 ? value : null;
}

function toGeminiContent(message) {
  const role = message.role === 'assistant' ? 'model' : 'user';
  if (Array.isArray(message.parts) && message.parts.length > 0) {
    return { role, parts: message.parts };
  }
  return { role, parts: [{ text: message.content }] };
}

// A feature (pronunciation, assessment grading) may use its own Gemini API (AI Studio) key and model;
// empty values fall back to the shared AI_* settings of the chatbot.
export function createFeatureAiClient(config, { apiKey, model }, fetchImpl = fetch) {
  const ownKey = Boolean(apiKey);
  return createAiClient(
    {
      ...config,
      AI_PROVIDER: ownKey ? 'gemini' : config.AI_PROVIDER,
      AI_API_KEY: ownKey ? apiKey : config.AI_API_KEY,
      // AI_BASE_URL belongs to the shared key (e.g. Vertex); an own key is a Gemini API (AI Studio) key.
      AI_BASE_URL: ownKey ? '' : config.AI_BASE_URL,
      AI_MODEL: model || config.AI_MODEL,
    },
    fetchImpl,
  );
}

export function createAiClient(config, fetchImpl = fetch) {
  const configured = config.AI_PROVIDER === 'gemini' && Boolean(config.AI_API_KEY);
  return {
    isConfigured() {
      return configured;
    },

    async generateReply({
      systemPrompt,
      messages,
      maxOutputTokens = config.AI_MAX_OUTPUT_TOKENS,
      temperature = 0.6,
      responseMimeType,
      responseSchema,
      // Chat replies are capped for storage; JSON results (e.g. pronunciation word feedback) may be longer.
      maxReplyLength = AI_MAX_REPLY_LENGTH,
    }) {
      if (!configured) {
        throw unavailable('AI chatbot is not configured.');
      }
      const model = config.AI_MODEL || 'gemini-3.1-flash-lite';
      const url = resolveGeminiUrl({
        model,
        baseUrl: config.AI_BASE_URL,
      });
      const contents = messages.map(toGeminiContent);
      const generationConfig = {
        temperature,
        maxOutputTokens,
        ...(responseMimeType ? { responseMimeType } : {}),
        ...(responseSchema ? { responseSchema } : {}),
      };
      const payload = {
        ...(systemPrompt ? { systemInstruction: { parts: [{ text: systemPrompt }] } } : {}),
        contents,
        generationConfig,
      };

      const startedAt = Date.now();
      let response;
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': config.AI_API_KEY,
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(config.AI_TIMEOUT_MS),
          redirect: 'error',
        });
      } catch {
        throw unavailable('AI service could not be reached. Please try again.');
      }

      const latencyMs = Math.max(0, Date.now() - startedAt);
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        if (response.status === 429) {
          throw new AppError(429, 'AI service is busy. Please try again shortly.');
        }
        throw unavailable('AI service is temporarily unavailable. Please try again.');
      }

      const result = await response.json().catch(() => null);
      if (!result || typeof result !== 'object') {
        throw unavailable('AI service returned an invalid result.');
      }
      const text = extractReplyText(result, maxReplyLength);
      const usage = result.usageMetadata ?? {};
      return {
        text,
        model: typeof result.modelVersion === 'string' && result.modelVersion.trim() ? result.modelVersion.trim().slice(0, 120) : model,
        promptTokens: toIntOrNull(usage.promptTokenCount),
        completionTokens: toIntOrNull(usage.candidatesTokenCount),
        latencyMs,
      };
    },
  };
}
