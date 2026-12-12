import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateAudioPayload,
  parseModelTranscript,
  createTranscriptionService,
  TranscriptionError,
  isSupportedAudio
} from '../../src/services/transcription.js';

test('Transcription Service Suite', async t => {
  await t.test('isSupportedAudio validates formats correctly', () => {
    assert.equal(isSupportedAudio('audio/wav', 'test.wav'), true);
    assert.equal(isSupportedAudio('audio/mpeg', 'test.mp3'), true);
    assert.equal(isSupportedAudio('audio/ogg', 'test.ogg'), true);
    assert.equal(isSupportedAudio('audio/webm', 'test.webm'), true);
    assert.equal(isSupportedAudio('application/octet-stream', 'song.wav'), true);
    assert.equal(isSupportedAudio('text/plain', 'test.txt'), false);
    assert.equal(isSupportedAudio('video/avi', 'test.avi'), false);
  });

  await t.test('validateAudioPayload throws on empty buffer', () => {
    assert.throws(
      () => validateAudioPayload({ buffer: Buffer.alloc(0), mimeType: 'audio/wav', filename: 'test.wav' }),
      err => err instanceof TranscriptionError && err.status === 400
    );
  });

  await t.test('validateAudioPayload throws on oversized payload (>25MB)', () => {
    assert.throws(
      () => validateAudioPayload({ buffer: Buffer.alloc(26 * 1024 * 1024), mimeType: 'audio/wav', filename: 'test.wav' }),
      err => err instanceof TranscriptionError && err.status === 413
    );
  });

  await t.test('validateAudioPayload throws on unsupported format', () => {
    assert.throws(
      () => validateAudioPayload({ buffer: Buffer.from('data'), mimeType: 'text/html', filename: 'index.html' }),
      err => err instanceof TranscriptionError && err.status === 415
    );
  });

  await t.test('parseModelTranscript extracts structured JSON with segments', () => {
    const raw = JSON.stringify({
      language: 'en',
      text: 'First line\nSecond line',
      segments: [
        { id: '1', text: 'First line', startMs: 500, endMs: 2000 },
        { id: '2', text: 'Second line', startMs: 2500, endMs: 4000 }
      ]
    });

    const parsed = parseModelTranscript(raw);
    assert.equal(parsed.language, 'en');
    assert.equal(parsed.segments.length, 2);
    assert.equal(parsed.segments[0].startMs, 500);
    assert.equal(parsed.segments[1].endMs, 4000);
  });

  await t.test('parseModelTranscript strips markdown code blocks', () => {
    const raw = '```json\n{"text": "Cleaned lyrics", "segments": [{"text": "Cleaned lyrics", "startMs": 1000, "endMs": 3000}]}\n```';
    const parsed = parseModelTranscript(raw);
    assert.equal(parsed.segments.length, 1);
    assert.equal(parsed.segments[0].text, 'Cleaned lyrics');
  });

  await t.test('parseModelTranscript falls back to plain text lines gracefully', () => {
    const raw = 'Simple lyric line one\nSimple lyric line two';
    const parsed = parseModelTranscript(raw);
    assert.equal(parsed.segments.length, 2);
    assert.equal(parsed.segments[0].text, 'Simple lyric line one');
    assert.equal(parsed.segments[0].startMs, -1);
  });

  await t.test('service throws 503 if no provider configured', async () => {
    const service = createTranscriptionService({ openRouterApiKey: null, whisperApiUrl: null });
    await assert.rejects(
      () => service.transcribe({ buffer: Buffer.from('audio'), mimeType: 'audio/wav', filename: 'test.wav' }),
      err => err instanceof TranscriptionError && err.status === 503
    );
  });

  await t.test('transcribes via OpenRouter multimodal audio with mocked fetch', async () => {
    const mockCompletion = {
      model: 'google/gemini-2.0-flash-001',
      choices: [
        {
          message: {
            content: JSON.stringify({
              language: 'en',
              text: 'Singing in the rain',
              segments: [
                { id: 's1', text: 'Singing in the rain', startMs: 1200, endMs: 3800 }
              ]
            })
          }
        }
      ]
    };

    const mockFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => mockCompletion
    });

    const service = createTranscriptionService({
      openRouterApiKey: 'test-key',
      fetchFn: mockFetch
    });

    const result = await service.transcribe({
      buffer: Buffer.from('mock-audio-bytes'),
      mimeType: 'audio/wav',
      filename: 'sample.wav'
    });

    assert.equal(result.success, true);
    assert.equal(result.engine, 'openrouter');
    assert.equal(result.hasWordTimings, false);
    assert.equal(result.segments.length, 1);
    assert.equal(result.segments[0].text, 'Singing in the rain');
    assert.equal(result.segments[0].startMs, 1200);
  });

  await t.test('transcribes via Whisper endpoint with word timings with mocked fetch', async () => {
    const mockWhisper = {
      text: 'First word second',
      language: 'en',
      duration: 3.0,
      segments: [
        {
          id: 0,
          text: 'First word second',
          start: 0.5,
          end: 2.5,
          words: [
            { word: 'First', start: 0.5, end: 1.0 },
            { word: 'word', start: 1.1, end: 1.6 },
            { word: 'second', start: 1.7, end: 2.5 }
          ]
        }
      ]
    };

    const mockFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => mockWhisper
    });

    const service = createTranscriptionService({
      whisperApiUrl: 'http://localhost:8080/v1/audio/transcriptions',
      fetchFn: mockFetch
    });

    const result = await service.transcribe({
      buffer: Buffer.from('mock-audio-bytes'),
      mimeType: 'audio/wav',
      filename: 'sample.wav'
    });

    assert.equal(result.success, true);
    assert.equal(result.engine, 'whisper');
    assert.equal(result.hasWordTimings, true);
    assert.equal(result.segments.length, 1);
    assert.equal(result.segments[0].words.length, 3);
    assert.equal(result.segments[0].words[0].word, 'First');
    assert.equal(result.segments[0].words[0].startMs, 500);
  });
});
