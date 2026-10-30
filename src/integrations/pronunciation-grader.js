import { logger } from '../shared/logger.js';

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
  if (config.PRONUNCIATION_GRADER === 'azure') return createAzureGrader(config, fetch);
  return { name: 'none', configured: false };
}

// Azure Speech REST API for short audio with pronunciation assessment.
// It accepts WAV PCM 16 kHz mono and at most 30 seconds of audio for assessment.
const AZURE_LOCALES = { en: 'en-US', zh: 'zh-CN' };
const MAX_SECONDS = 30;
const BYTES_PER_SECOND = 16000 * 2; // 16 kHz, mono, 16-bit
const ERROR_TYPES = {
  None: 'none',
  Mispronunciation: 'mispronunciation',
  Omission: 'omission',
  Insertion: 'insertion',
};
const NO_SPEECH = ['NoMatch', 'InitialSilenceTimeout', 'BabbleTimeout'];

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

function createAzureGrader(config, fetch) {
  const endpoint =
    config.AZURE_SPEECH_ENDPOINT ||
    `https://${config.AZURE_SPEECH_REGION}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1`;
  const percent = (value) => Math.round(Math.min(100, Math.max(0, Number(value))) * 10) / 10;
  // Logs status/code only: never the key, the reference text or the audio.
  const failure = (code, retryable, fields) => {
    logger.error('grader_request_failed', { grader: 'azure', code, ...fields });
    return new GraderError(code, { retryable });
  };

  return {
    name: 'azure',
    configured: true,
    async evaluate({ audio, referenceText, languageCode, rubricVersion }) {
      const locale = AZURE_LOCALES[languageCode];
      if (!locale) throw new GraderError('LANGUAGE_UNSUPPORTED');
      inspectWav(audio);
      const assessment = Buffer.from(
        JSON.stringify({
          ReferenceText: referenceText,
          GradingSystem: 'HundredMark',
          Granularity: 'Word',
          Dimension: 'Comprehensive',
          EnableMiscue: 'True',
        }),
      ).toString('base64');
      const url = new URL(endpoint);
      url.searchParams.set('language', locale);
      url.searchParams.set('format', 'detailed');
      let response;
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: {
            'Ocp-Apim-Subscription-Key': config.AZURE_SPEECH_KEY,
            'Content-Type': 'audio/wav; codecs=audio/pcm; samplerate=16000',
            Accept: 'application/json',
            'Pronunciation-Assessment': assessment,
          },
          body: audio,
          signal: AbortSignal.timeout(30000),
        });
      } catch (error) {
        throw failure('GRADER_UNAVAILABLE', true, { cause: error?.cause?.code ?? error?.name });
      }
      // 400: invalid audio or language; 401/403: key or region misconfigured (retry after it is fixed).
      if (response.status === 400) throw failure('AUDIO_REJECTED', false, { status: 400 });
      if (!response.ok) throw failure('GRADER_UNAVAILABLE', true, { status: response.status });
      const result = await response.json().catch(() => null);
      const status = result?.RecognitionStatus;
      if (NO_SPEECH.includes(status)) throw new GraderError('NO_SPEECH');
      if (status !== 'Success')
        throw failure('GRADER_UNAVAILABLE', true, { status: response.status, recognition: status });
      const best = result.NBest?.[0];
      if (!best) throw failure('INVALID_EVALUATION', false, { recognition: status });
      return {
        transcript: best.Display ?? result.DisplayText,
        metrics: {
          overall: percent(best.PronScore),
          accuracy: percent(best.AccuracyScore),
          fluency: percent(best.FluencyScore),
          completeness: percent(best.CompletenessScore),
        },
        // Unknown error types stay unmapped so saveEvaluation rejects them instead of hiding an error.
        wordFeedback: (best.Words ?? []).slice(0, 500).map((word) => ({
          word: word.Word,
          accuracy: percent(word.AccuracyScore ?? 0),
          errorType: ERROR_TYPES[word.ErrorType] ?? String(word.ErrorType),
        })),
        evaluatorVersion: `azure-short-audio:HundredMark:Word:${rubricVersion}`,
      };
    },
  };
}
