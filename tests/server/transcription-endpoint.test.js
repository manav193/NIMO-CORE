import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../../src/server/server.js';

const TEST_PORT = 8792;
const BASE = `http://127.0.0.1:${TEST_PORT}`;

test('NIMO-CORE Server /api/nimo/transcribe Suite', async t => {
  const mockTranscriptionService = {
    async transcribe({ buffer, mimeType, filename, language }) {
      if (buffer.length === 0) {
        const err = new Error('Empty audio');
        err.status = 400;
        throw err;
      }
      return {
        success: true,
        provider: 'nimo-core',
        engine: 'openrouter',
        hasWordTimings: false,
        language: language || 'en',
        text: 'Hello from NIMO CORE audio recognition',
        segments: [
          {
            id: 'seg-0',
            text: 'Hello from NIMO CORE audio recognition',
            startMs: 1000,
            endMs: 3500
          }
        ]
      };
    }
  };

  const server = createServer({ transcriptionService: mockTranscriptionService });
  await new Promise(resolve => server.listen(TEST_PORT, '127.0.0.1', resolve));

  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
  });

  await t.test('POST /api/nimo/transcribe handles JSON base64 payload', async () => {
    const dummyAudio = Buffer.from('mock-audio-bytes').toString('base64');
    const res = await fetch(`${BASE}/api/nimo/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audio: dummyAudio,
        format: 'wav',
        language: 'en'
      })
    });

    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.success, true);
    assert.equal(data.provider, 'nimo-core');
    assert.equal(data.hasWordTimings, false);
    assert.equal(data.segments.length, 1);
    assert.equal(data.segments[0].text, 'Hello from NIMO CORE audio recognition');
    assert.equal(data.segments[0].startMs, 1000);
  });

  await t.test('POST /v1/transcribe works as endpoint alias', async () => {
    const dummyAudio = Buffer.from('mock-audio-bytes').toString('base64');
    const res = await fetch(`${BASE}/v1/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audio: dummyAudio,
        format: 'wav'
      })
    });

    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.success, true);
  });

  await t.test('POST /api/nimo/transcribe handles multipart/form-data', async () => {
    const formData = new FormData();
    const blob = new Blob([Buffer.from('wav-header-and-samples')], { type: 'audio/wav' });
    formData.append('file', blob, 'sample.wav');
    formData.append('language', 'es');

    const res = await fetch(`${BASE}/api/nimo/transcribe`, {
      method: 'POST',
      body: formData
    });

    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.success, true);
    assert.equal(data.language, 'es');
  });

  await t.test('POST /api/nimo/transcribe rejects missing audio property in JSON with 400', async () => {
    const res = await fetch(`${BASE}/api/nimo/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'wav' })
    });

    assert.equal(res.status, 400);
    const data = await res.json();
    assert.equal(data.success, false);
  });

  await t.test('GET /api/nimo/transcribe returns 405 Method Not Allowed', async () => {
    const res = await fetch(`${BASE}/api/nimo/transcribe`);
    assert.equal(res.status, 405);
  });
});
