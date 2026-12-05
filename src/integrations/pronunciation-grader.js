import { AppError } from '../shared/errors/app-error.js';
import { logger } from '../shared/logger.js';
import { createFeatureAiClient } from './ai-client.js';

// Pronunciation graders. Each one returns { transcript, metrics, wordFeedback, evaluatorVersion } on the
// 0–100 scale of the pronunciation contract, or throws GraderError. Scores only ever come from a real grader.
export class GraderError extends Error {
  constructor(code, { retryable = false } = {}) {
    super(code);
    this.name = 'GraderError';
    this.code = code;
    this.retryable = retryable;
  }
}

// `none` is the default: the worker then grades nothing and attempts stay pending.
export function createPronunciationGrader(config, { fetch = globalThis.fetch } = {}) {
  if (config.PRONUNCIATION_GRADER === 'gemini') return createGeminiGrader(config, fetch);
  return { name: 'none', configured: false };
}

// Recordings stay WAV PCM 16 kHz mono 16-bit and at most 30 seconds: Android already records this format,
// Gemini accepts it, and the short limit keeps each grading request small.
const MAX_SECONDS = 30;
const BYTES_PER_SECOND = 16000 * 2; // 16 kHz, mono, 16-bit
const MAX_WORDS = 500;

// Checks the RIFF/WAVE header before paying for a request: PCM, mono, 16 kHz, 16-bit, ≤ 30 s.
export function inspectWav(audio) {
  const unsupported = () => new GraderError('AUDIO_FORMAT_UNSUPPORTED');
  if (audio.length < 12 || audio.toString('ascii', 0, 4) !== 'RIFF' || audio.toString('ascii', 8, 12) !== 'WAVE') {
    throw unsupported();
  }
  let format;
  for (let offset = 12; offset + 8 <= audio.length;) {
    const id = audio.toString('ascii', offset, offset + 4);
    const size = audio.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ' && body + 16 <= audio.length) {
      format = {
        codec: audio.readUInt16LE(body),
        channels: audio.readUInt16LE(body + 2),
        sampleRate: audio.readUInt32LE(body + 4),
        bitsPerSample: audio.readUInt16LE(body + 14),
      };
    }
    if (id === 'data') {
      if (
        !format ||
        format.codec !== 1 ||
        format.channels !== 1 ||
        format.sampleRate !== 16000 ||
        format.bitsPerSample !== 16
      ) {
        throw unsupported();
      }
      // Streaming recorders may leave the size unset; count the bytes actually present.
      const dataBytes = Math.min(size, audio.length - body);
      if (dataBytes <= 0) throw unsupported();
      if (dataBytes > MAX_SECONDS * BYTES_PER_SECOND) throw new GraderError('AUDIO_TOO_LONG');
      return { seconds: dataBytes / BYTES_PER_SECOND };
    }
    offset = body + size + (size % 2); // chunks are word aligned
  }
  throw unsupported();
}

// --- Gemini grader: sends the recording and the reference text to the Gemini API and asks for word-level
// feedback as JSON. It uses PRONUNCIATION_AI_API_KEY / PRONUNCIATION_AI_MODEL when set, else the shared AI_* ones.
const GEMINI_LANGUAGES = { en: 'English', zh: 'Mandarin Chinese' };
const ERROR_TYPES = new Set(['none', 'mispronunciation', 'omission', 'insertion']);
// The model only scores each word and the fluency; accuracy, completeness and overall are computed here.
const OVERALL_WEIGHTS = { accuracy: 0.6, fluency: 0.2, completeness: 0.2 };

const RESPONSE_SCHEMA = Object.freeze({
  type: 'OBJECT',
  properties: {
    speechDetected: { type: 'BOOLEAN' },
    transcript: { type: 'STRING' },
    fluency: { type: 'INTEGER' },
    words: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          word: { type: 'STRING' },
          accuracy: { type: 'INTEGER' },
          errorType: { type: 'STRING', enum: [...ERROR_TYPES] },
        },
        required: ['word', 'accuracy', 'errorType'],
      },
    },
  },
  required: ['speechDetected', 'transcript', 'fluency', 'words'],
});

function buildSystemPrompt(languageName) {
  return [
    `You are a strict, consistent pronunciation assessor for learners of ${languageName}.`,
    'The learner tried to read the reference text aloud; the recording is attached. Judge only pronunciation, not grammar or meaning.',
    'First transcribe exactly what you hear, then compare it with the reference text. Learners often skip or change words:'
      + ' never fill in words that are not audible in the recording.',
    'Return ONLY JSON with these fields:',
    '- speechDetected: false only if the recording has no human speech at all (silence or only noise).',
    '- transcript: exactly what the learner said, written in the script of the target language.',
    '- fluency: integer 0-100, natural pace and rhythm without long pauses, hesitations or repetitions.',
    '- words: the reference text in order, one entry per word (English: each word without punctuation;'
      + ' Mandarin Chinese: each Chinese character, ignoring punctuation). For each entry:',
    '  errorType "omission" if it was not said (accuracy 0), "mispronunciation" if it was said clearly wrong'
      + ' (for Chinese also a wrong tone), otherwise "none";',
    '  accuracy is an integer 0-100: how close that spoken word is to a native speaker'
      + (languageName === 'Mandarin Chinese' ? ', including its tone.' : '.')
      + ' Skipped words are already counted as omissions, so do not lower the accuracy of the words that were said.',
    '  Add an entry with errorType "insertion" for each extra word the learner said, at the place it was said.',
    'The same recording must always get the same scores.',
  ].join('\n');
}

const percent = (value) => Math.round(Math.min(100, Math.max(0, Number(value))) * 10) / 10;
const isScore = (value) => typeof value === 'number' && Number.isFinite(value);

function createGeminiGrader(config, fetch) {
  const ai = createFeatureAiClient(
    config,
    { apiKey: config.PRONUNCIATION_AI_API_KEY, model: config.PRONUNCIATION_AI_MODEL },
    fetch,
  );
  // Logs status/code only: never the key, the reference text or the audio.
  const failure = (code, retryable, fields) => {
    logger.error('grader_request_failed', { grader: 'gemini', code, ...fields });
    return new GraderError(code, { retryable });
  };

  // The model output is checked strictly: a malformed answer is retried, never saved as a score.
  function toEvaluation(text, model, rubricVersion) {
    let result;
    try {
      result = JSON.parse(String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
    } catch {
      throw failure('INVALID_EVALUATION', true, { reason: 'json' });
    }
    if (result?.speechDetected === false) throw new GraderError('NO_SPEECH');
    const words = Array.isArray(result?.words) ? result.words.slice(0, MAX_WORDS) : null;
    if (
      typeof result?.transcript !== 'string' ||
      !isScore(result.fluency) ||
      !words?.length ||
      words.some(
        (word) =>
          typeof word?.word !== 'string' || !word.word.trim() || !isScore(word.accuracy) || !ERROR_TYPES.has(word.errorType),
      )
    ) {
      throw failure('INVALID_EVALUATION', true, { reason: 'shape' });
    }
    // Accuracy and completeness are computed from the word list, not estimated: accuracy is the mean score of
    // the reference words that were said, completeness the share of reference words the learner did not skip.
    const reference = words.filter((word) => word.errorType !== 'insertion');
    if (!reference.length) throw failure('INVALID_EVALUATION', true, { reason: 'no_reference_words' });
    const spoken = reference.filter((word) => word.errorType !== 'omission');
    const scores = {
      accuracy: spoken.length ? percent(spoken.reduce((sum, word) => sum + percent(word.accuracy), 0) / spoken.length) : 0,
      fluency: percent(result.fluency),
      completeness: percent((spoken.length / reference.length) * 100),
    };
    const overall = percent(
      Object.entries(OVERALL_WEIGHTS).reduce((sum, [key, weight]) => sum + scores[key] * weight, 0),
    );
    return {
      transcript: result.transcript.trim().slice(0, 10000),
      metrics: { overall, ...scores },
      wordFeedback: words.map((word) => ({
        word: word.word.trim().slice(0, 200),
        accuracy: word.errorType === 'omission' ? 0 : percent(word.accuracy),
        errorType: word.errorType,
      })),
      evaluatorVersion: `gemini:${model}:${rubricVersion}`.slice(0, 200),
    };
  }

  return {
    name: 'gemini',
    configured: ai.isConfigured(),
    async evaluate({ audio, referenceText, languageCode, rubricVersion }) {
      const languageName = GEMINI_LANGUAGES[languageCode];
      if (!languageName) throw new GraderError('LANGUAGE_UNSUPPORTED');
      inspectWav(audio);
      let reply;
      try {
        reply = await ai.generateReply({
          systemPrompt: buildSystemPrompt(languageName),
          messages: [
            {
              role: 'user',
              parts: [
                // Audio first, so the model hears the recording before it reads the expected text.
                { inlineData: { mimeType: 'audio/wav', data: audio.toString('base64') } },
                { text: `Reference text:\n${referenceText}` },
              ],
            },
          ],
          temperature: 0,
          maxOutputTokens: 8192,
          maxReplyLength: 100000,
          responseMimeType: 'application/json',
          responseSchema: RESPONSE_SCHEMA,
        });
      } catch (error) {
        // 400 means Gemini refused the content (safety); anything else (429, outage, timeout) is retried.
        if (error instanceof AppError && error.status === 400) throw failure('AUDIO_REJECTED', false, { status: 400 });
        throw failure('GRADER_UNAVAILABLE', true, { status: error?.status, cause: error?.name });
      }
      return toEvaluation(reply.text, reply.model, rubricVersion);
    },
  };
}
