import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { AudioNotFoundError, createAudioStorage } from "../server/audio-storage.js";

const userId = "94c3e89e-7278-40ba-bae9-aed032d4cb53";
const trackId = "3515c78b-5045-4132-9f7d-e234cb7c2442";

async function createTemporaryFile(t, contents = "audio data") {
  const directory = await mkdtemp(path.join(tmpdir(), "watlab-audio-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "upload.tmp");
  await writeFile(file, contents);
  return { directory, file };
}

async function readStream(stream) {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString();
}

test("stores, reads, and deletes local audio under its owner's directory", async (t) => {
  const { directory, file } = await createTemporaryFile(t);
  const storage = createAudioStorage({ driver: "local", directory });
  const audio = { userId, trackId, extension: "wav" };

  await storage.storeAudio({
    ...audio,
    sourcePath: file,
    mimeType: "audio/wav",
    sizeBytes: 10,
  });
  assert.equal(await readStream(await storage.getAudioStream(audio)), "audio data");
  await storage.deleteAudio(audio);
  await assert.rejects(readFile(path.join(directory, userId, `${trackId}.wav`)), {
    code: "ENOENT",
  });
});

test("uses a private owner-scoped R2 object key for store, read, and delete", async (t) => {
  const { file } = await createTemporaryFile(t);
  const commands = [];
  const client = {
    send: async (command) => {
      commands.push(command);
      if (command instanceof PutObjectCommand) {
        await readStream(command.input.Body);
      }
      if (command instanceof GetObjectCommand) {
        return { Body: Readable.from(["audio data"]) };
      }
      return {};
    },
  };
  const storage = createAudioStorage({
    driver: "r2",
    bucket: "watlab-audio",
    client,
  });
  const audio = { userId, trackId, extension: "wav" };

  await storage.storeAudio({
    ...audio,
    sourcePath: file,
    mimeType: "audio/wav",
    sizeBytes: 10,
  });
  assert.ok(commands[0] instanceof PutObjectCommand);
  assert.equal(commands[0].input.Bucket, "watlab-audio");
  assert.equal(commands[0].input.Key, `users/${userId}/tracks/${trackId}.wav`);
  assert.equal(commands[0].input.ACL, undefined);
  assert.equal(await readStream(await storage.getAudioStream(audio)), "audio data");
  await storage.deleteAudio(audio);
  assert.ok(commands[1] instanceof GetObjectCommand);
  assert.ok(commands[2] instanceof DeleteObjectCommand);
  await assert.rejects(readFile(file), { code: "ENOENT" });
});

test("reports missing R2 objects as missing audio", async () => {
  const storage = createAudioStorage({
    driver: "r2",
    bucket: "watlab-audio",
    client: {
      send: async () => {
        const error = new Error("not found");
        error.name = "NoSuchKey";
        throw error;
      },
    },
  });

  await assert.rejects(
    storage.getAudioStream({ userId, trackId, extension: "wav" }),
    AudioNotFoundError,
  );
});
