import assert from "node:assert/strict";
import test from "node:test";
import { createWavFromPcmChunks, createWavSegment } from "../docs/audio-utils.js";

function createAudioBuffer(channels, sampleRate = 4) {
  return {
    duration: channels[0].length / sampleRate,
    getChannelData: (index) => channels[index],
    length: channels[0].length,
    numberOfChannels: channels.length,
    sampleRate,
  };
}

test("crops a range, applies volume and fades, and creates a valid WAV header", async () => {
  const audio = createAudioBuffer([new Float32Array([0.25, 0.5, 0.5, 0.75])]);
  const wav = createWavSegment(audio, 0.25, 1, {
    volume: 200,
    fadeIn: 0.25,
    fadeOut: 0.25,
  });
  const bytes = new DataView(await wav.arrayBuffer());

  assert.equal(wav.type, "audio/wav");
  assert.equal(bytes.getUint32(4, true), 42);
  assert.equal(bytes.getUint16(22, true), 1);
  assert.equal(bytes.getUint32(24, true), 4);
  assert.deepEqual(
    [bytes.getInt16(44, true), bytes.getInt16(46, true), bytes.getInt16(48, true)],
    [0, 32767, 0],
  );
});

test("interleaves samples from each channel", async () => {
  const audio = createAudioBuffer([
    new Float32Array([0.5, 0.25]),
    new Float32Array([-0.5, -0.25]),
  ], 2);
  const wav = createWavSegment(audio, 0, 1);
  const bytes = new DataView(await wav.arrayBuffer());

  assert.equal(bytes.getUint16(22, true), 2);
  assert.deepEqual(
    [bytes.getInt16(44, true), bytes.getInt16(46, true), bytes.getInt16(48, true), bytes.getInt16(50, true)],
    [16383, -16384, 8191, -8192],
  );
});

test("builds a WAV from streamed PCM chunks", async () => {
  const firstChunk = new Uint8Array([0x00, 0x40, 0x00, 0xc0]);
  const secondChunk = new Uint8Array([0x00, 0x20, 0x00, 0xe0]);
  const wav = createWavFromPcmChunks([firstChunk, secondChunk], 1, 8000);
  const bytes = new DataView(await wav.arrayBuffer());

  assert.equal(bytes.getUint16(22, true), 1);
  assert.equal(bytes.getUint32(24, true), 8000);
  assert.deepEqual(
    [bytes.getInt16(44, true), bytes.getInt16(46, true), bytes.getInt16(48, true), bytes.getInt16(50, true)],
    [16384, -16384, 8192, -8192],
  );
});

test("rejects invalid ranges and overlapping fades", () => {
  const audio = createAudioBuffer([new Float32Array([0, 0, 0, 0])]);

  assert.throws(() => createWavSegment(audio, -0.1, 0.5), /intervalo/);
  assert.throws(
    () => createWavSegment(audio, 0, 1, { fadeIn: 0.75, fadeOut: 0.5 }),
    /fades juntos/,
  );
  assert.throws(() => createWavSegment(audio, 0, 1, { volume: 201 }), /volume/);
});
