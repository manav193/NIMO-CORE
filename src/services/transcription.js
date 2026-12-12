/**
 * Dedicated Transcription Service for NIMO CORE.
 * Supports Whisper-compatible endpoints and OpenRouter multimodal audio models
 * for server-side speech-to-text and lyrics alignment.
 */

export const MAX_AUDIO_BYTES = 25 * 1024 * 1024; // 25 MB

export const SUPPORTED_AUDIO_MIME_TYPES = new Set([
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/mpeg',
  'audio/mp3',
  'audio/ogg',
  'audio/vorbis',
  'audio/webm',
  'audio/flac',
  'audio/x-flac',
  'audio/m4a',
  'audio/x-m4a',
  'audio/aac',
  'audio/mp4'
]);

export const SUPPORTED_AUDIO_EXTENSIONS = new Set([
  'wav', 'mp3', 'ogg', 'webm', 'flac', 'm4a', 'aac'
]);

export function getFileExtension(filename = '') {
  const match = /\.([^.]+)$/.exec(filename);
  return match ? match[1].toLowerCase() : '';
}

export function isSupportedAudio(mimeType = '', filename = '') {
  const cleanMime = (mimeType || '').split(';')[0].trim().toLowerCase();
  if (SUPPORTED_AUDIO_MIME_TYPES.has(cleanMime)) return true;
  const ext = getFileExtension(filename);
  return SUPPORTED_AUDIO_EXTENSIONS.has(ext);
}

export class TranscriptionError extends Error {
  constructor(message, { status = 500, code = 'TRANSCRIPTION_ERROR' } = {}) {
    super(message);
    this.name = 'TranscriptionError';
    this.status = status;
    this.code = code;
  }
}

/**
 * Validates audio payload parameters before processing.
 */
export function validateAudioPayload({ buffer, mimeType, filename }) {
  if (!buffer || buffer.length === 0) {
    throw new TranscriptionError('Audio payload is empty. Provide a valid audio file.', {
      status: 400,
      code: 'EMPTY_AUDIO_PAYLOAD'
    });
  }

  if (buffer.length > MAX_AUDIO_BYTES) {
    const mb = (buffer.length / (1024 * 1024)).toFixed(1);
    throw new TranscriptionError(`Audio payload is ${mb} MB, exceeding the 25 MB limit.`, {
      status: 413,
      code: 'PAYLOAD_TOO_LARGE'
    });
  }

  if (!isSupportedAudio(mimeType, filename)) {
    throw new TranscriptionError(
      `Unsupported audio format (${mimeType || 'unknown'}). Supported formats: WAV, MP3, OGG, WebM, FLAC, M4A, AAC.`,
      { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' }
    );
  }
}

/**
 * Parses structured JSON transcript from model output safely.
 */
export function parseModelTranscript(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new TranscriptionError('Model returned empty transcript response.', {
      status: 502,
      code: 'EMPTY_UPSTREAM_RESPONSE'
    });
  }

  // Remove markdown code fences if present
  let cleaned = rawText.trim();
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(cleaned);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }

  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object') {
      const text = typeof parsed.text === 'string' ? parsed.text.trim() : '';
      const rawSegments = Array.isArray(parsed.segments) ? parsed.segments : [];
      const segments = rawSegments.map((s, idx) => ({
        id: s.id ? String(s.id) : `seg-${idx}`,
        text: typeof s.text === 'string' ? s.text.trim() : '',
        startMs: Number.isFinite(s.startMs) ? Math.max(0, Math.round(s.startMs)) : 0,
        endMs: Number.isFinite(s.endMs) ? Math.max(0, Math.round(s.endMs)) : 0,
        words: Array.isArray(s.words)
          ? s.words.map(w => ({
              word: String(w.word || '').trim(),
              startMs: Math.max(0, Math.round(w.startMs || 0)),
              endMs: Math.max(0, Math.round(w.endMs || 0))
            })).filter(w => Boolean(w.word))
          : undefined
      })).filter(s => Boolean(s.text));

      return {
        text: text || segments.map(s => s.text).join('\n'),
        segments,
        language: typeof parsed.language === 'string' ? parsed.language : undefined
      };
    }
  } catch {
    // If not strict JSON, treat lines as plain text lines
  }

  // Fallback to line splitting
  const lines = cleaned.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const segments = lines.map((line, idx) => ({
    id: `seg-${idx}`,
    text: line,
    startMs: -1,
    endMs: -1
  }));

  return {
    text: lines.join('\n'),
    segments,
    language: undefined
  };
}

/**
 * Creates a configured TranscriptionService instance.
 */
export function createTranscriptionService({
  openRouterApiKey = null,
  whisperApiUrl = null,
  whisperApiKey = null,
  audioModel = 'google/gemini-2.5-flash',
  fetchFn = globalThis.fetch,
  timeoutMs = 60000
} = {}) {
  const customFetch = typeof fetchFn === 'function' ? fetchFn : globalThis.fetch;

  return {
    /**
     * Transcribes audio using available configured backend adapters.
     */
    async transcribe({
      buffer,
      mimeType = 'audio/wav',
      filename = 'audio.wav',
      language = null,
      prompt = null,
      signal = null,
      requestId = null
    }) {
      validateAudioPayload({ buffer, mimeType, filename });

      // Adapter 1: Dedicated Whisper endpoint if configured
      if (whisperApiUrl) {
        return this.transcribeWithWhisper({
          buffer,
          mimeType,
          filename,
          language,
          prompt,
          signal,
          requestId
        });
      }

      // Adapter 2: OpenRouter multimodal audio completion
      if (openRouterApiKey) {
        return this.transcribeWithOpenRouter({
          buffer,
          mimeType,
          filename,
          language,
          prompt,
          signal,
          requestId
        });
      }

      throw new TranscriptionError(
        'No transcription provider is configured on NIMO CORE. Set OPENROUTER_API_KEY or WHISPER_API_URL in the server environment.',
        { status: 503, code: 'PROVIDER_NOT_CONFIGURED' }
      );
    },

    /**
     * Transcribes via OpenAI-compatible Whisper endpoint.
     */
    async transcribeWithWhisper({
      buffer,
      mimeType,
      filename,
      language,
      prompt,
      signal
    }) {
      const formData = new FormData();
      const blob = new Blob([buffer], { type: mimeType });
      formData.append('file', blob, filename);
      formData.append('model', 'whisper-1');
      formData.append('response_format', 'verbose_json');
      formData.append('timestamp_granularities[]', 'word');
      formData.append('timestamp_granularities[]', 'segment');
      if (language) formData.append('language', language);
      if (prompt) formData.append('prompt', prompt);

      const headers = {};
      if (whisperApiKey) {
        headers['Authorization'] = `Bearer ${whisperApiKey.trim()}`;
      }

      let response;
      try {
        response = await customFetch(whisperApiUrl, {
          method: 'POST',
          headers,
          body: formData,
          signal
        });
      } catch (err) {
        if (err.name === 'AbortError') throw err;
        throw new TranscriptionError(`Failed to reach upstream Whisper service: ${err.message}`, {
          status: 502,
          code: 'UPSTREAM_NETWORK_ERROR'
        });
      }

      if (!response.ok) {
        throw new TranscriptionError(`Upstream Whisper service returned HTTP ${response.status}`, {
          status: response.status >= 400 && response.status < 500 ? response.status : 502,
          code: 'UPSTREAM_SERVICE_ERROR'
        });
      }

      const json = await response.json();
      const segments = (json.segments || []).map((s, idx) => ({
        id: `seg-${s.id ?? idx}`,
        text: (s.text || '').trim(),
        startMs: Math.round((s.start || 0) * 1000),
        endMs: Math.round((s.end || 0) * 1000),
        words: Array.isArray(s.words)
          ? s.words.map(w => ({
              word: (w.word || '').trim(),
              startMs: Math.round((w.start || 0) * 1000),
              endMs: Math.round((w.end || 0) * 1000)
            })).filter(w => Boolean(w.word))
          : undefined
      }));

      const hasWordTimings = segments.some(s => Array.isArray(s.words) && s.words.length > 0);

      return {
        success: true,
        provider: 'nimo-core',
        engine: 'whisper',
        hasWordTimings,
        language: json.language || language || undefined,
        durationSec: json.duration,
        text: (json.text || '').trim(),
        segments
      };
    },

    /**
     * Transcribes via OpenRouter multimodal audio chat completion.
     */
    async transcribeWithOpenRouter({
      buffer,
      mimeType,
      filename = 'audio.wav',
      language,
      prompt,
      signal,
      requestId
    }) {
      const base64Audio = Buffer.from(buffer).toString('base64');
      const cleanMime = (mimeType || 'audio/wav').split(';')[0].trim().toLowerCase();
      let format = getFileExtension(filename);
      if (!format) {
        if (cleanMime.includes('wav')) format = 'wav';
        else if (cleanMime.includes('mp3') || cleanMime.includes('mpeg')) format = 'mp3';
        else if (cleanMime.includes('ogg')) format = 'ogg';
        else if (cleanMime.includes('webm')) format = 'webm';
        else if (cleanMime.includes('flac')) format = 'flac';
        else if (cleanMime.includes('m4a')) format = 'm4a';
        else if (cleanMime.includes('aac')) format = 'aac';
        else format = 'wav';
      }

      const systemPrompt = [
        'You are an expert song lyric transcriber and audio alignment assistant.',
        'Transcribe the vocals and spoken lyrics from the provided audio file with precise timestamps.',
        'Output ONLY a valid JSON object matching this exact schema without any markdown formatting or commentary:',
        '{',
        '  "language": "en",',
        '  "text": "Full transcribed lyrics\\nLine two",',
        '  "segments": [',
        '    {',
        '      "id": "seg-0",',
        '      "text": "Line one lyric text",',
        '      "startMs": 1000,',
        '      "endMs": 3500',
        '    }',
        '  ]',
        '}',
        'Timestamps must be positive integers in milliseconds (ms).',
        'Segments must be ordered chronologically.',
        language ? `Expected language: ${language}.` : 'Detect the singing language accurately.'
      ].join('\n');

      const userContent = [
        { type: 'text', text: prompt ? `Lyrics hint: ${prompt}\nTranscribe this audio:` : 'Transcribe this audio file into timestamped lyric lines in JSON format:' },
        {
          type: 'input_audio',
          input_audio: {
            data: base64Audio,
            format: format
          }
        }
      ];

      const requestPayload = {
        model: audioModel,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userContent }
        ],
        temperature: 0.1
      };

      const controller = new AbortController();
      const effectiveSignal = signal || controller.signal;
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

      let response;
      try {
        response = await customFetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${openRouterApiKey.trim()}`,
            'HTTP-Referer': 'https://manavagarwal.me',
            'X-Title': 'NIMO-CORE-Wavy-Transcription',
            ...(requestId ? { 'X-Request-ID': requestId } : {})
          },
          body: JSON.stringify(requestPayload),
          signal: effectiveSignal
        });
      } catch (err) {
        clearTimeout(timeoutId);
        if (err.name === 'AbortError') throw err;
        throw new TranscriptionError(`Failed to reach OpenRouter: ${err.message}`, {
          status: 502,
          code: 'OPENROUTER_NETWORK_ERROR'
        });
      } finally {
        clearTimeout(timeoutId);
      }

      if (!response.ok) {
        let errorDetail = `HTTP ${response.status}`;
        try {
          const errJson = await response.json();
          if (errJson?.error?.message) errorDetail = errJson.error.message;
        } catch {
          // Ignore json parse error
        }
        throw new TranscriptionError(`OpenRouter audio transcription failed: ${errorDetail}`, {
          status: response.status === 429 ? 429 : 502,
          code: response.status === 429 ? 'RATE_LIMITED' : 'OPENROUTER_ERROR'
        });
      }

      const completion = await response.json();
      const content = completion?.choices?.[0]?.message?.content || '';
      const parsed = parseModelTranscript(content);

      // Multimodal LLM transcripts provide segment-level/line-level timestamps.
      // Word timings are not acoustically verified, so hasWordTimings is false.
      return {
        success: true,
        provider: 'nimo-core',
        engine: 'openrouter',
        model: completion?.model || audioModel,
        hasWordTimings: false,
        language: parsed.language || language || undefined,
        text: parsed.text,
        segments: parsed.segments
      };
    }
  };
}
