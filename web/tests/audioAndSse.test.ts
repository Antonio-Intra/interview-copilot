import assert from 'node:assert/strict';
import test from 'node:test';
import { downsampleTo16k, encodeWavBytes16kMono } from '../src/lib/audioCapture.ts';
import { createSseStreamParser } from '../src/lib/sseParser.ts';

test('downsampleTo16k reduces 48kHz to 16kHz at 1:3 ratio', () => {
  const input = new Float32Array(480);
  for (let i = 0; i < input.length; i++) {
    input[i] = Math.sin((2 * Math.PI * 440 * i) / 48000);
  }
  const output = downsampleTo16k(input, 48000);
  assert.equal(output.length, 160);
});

test('encodeWavBytes16kMono writes valid RIFF/WAVE 16kHz mono PCM header', () => {
  const chunk = new Float32Array(1600).fill(0.25);
  const bytes = encodeWavBytes16kMono([chunk], 16000);
  const ascii = (start: number, len: number) =>
    String.fromCharCode(...bytes.slice(start, start + len));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  assert.equal(ascii(0, 4), 'RIFF');
  assert.equal(ascii(8, 4), 'WAVE');
  assert.equal(ascii(12, 4), 'fmt ');
  assert.equal(view.getUint16(20, true), 1); // PCM
  assert.equal(view.getUint16(22, true), 1); // Mono
  assert.equal(view.getUint32(24, true), 16000); // Sample rate
  assert.equal(view.getUint16(34, true), 16); // Bits per sample
  assert.equal(ascii(36, 4), 'data');
  assert.equal(view.getUint32(40, true), 3200);
  assert.equal(bytes.byteLength, 44 + 3200);
});

test('createSseStreamParser handles chunked delta, structured, and done events', () => {
  const parser = createSseStreamParser();
  const part1 = 'event: delta\ndata: {"textDelta":"Ola ","accumulatedLength":4}\n\nevent: struc';
  const part2 =
    'tured\ndata: {"suggestion":{"isQuestion":true,"detectedQuestion":"Teste?","quickBullets":["A","B","C"],"detailedAnswer":"Resp","rawText":"raw"}}\n\nevent: done\ndata: {"sessionId":"s1","turnCount":1,"latencyMs":900}\n\n';

  const frames1 = parser.feed(part1);
  assert.equal(frames1.length, 1);
  assert.equal(frames1[0]?.event, 'delta');

  const frames2 = parser.feed(part2);
  assert.equal(frames2.length, 2);
  assert.equal(frames2[0]?.event, 'structured');
  assert.equal(frames2[1]?.event, 'done');
  assert.equal(parser.flush().length, 0);
});
