import { createReadStream } from "node:fs";
import { mkdir, rename, unlink } from "node:fs/promises";
import path from "node:path";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";

export class AudioNotFoundError extends Error {
  constructor() {
    super("Arquivo de áudio não encontrado.");
    this.name = "AudioNotFoundError";
  }
}

function objectKey(userId, trackId, extension) {
  return `users/${userId}/tracks/${trackId}.${extension}`;
}

function isMissingObject(error) {
  return error.name === "NoSuchKey" || error.$metadata?.httpStatusCode === 404;
}

export function createAudioStorage({ driver, directory, bucket, client }) {
  if (driver !== "local" && driver !== "r2") {
    throw new Error("AUDIO_STORAGE_DRIVER deve ser local ou r2.");
  }
  if (driver === "local" && !directory) {
    throw new Error("O diretório do armazenamento local é obrigatório.");
  }
  if (driver === "r2" && (!bucket || !client)) {
    throw new Error("Bucket e cliente R2 são obrigatórios.");
  }

  async function storeAudio({
    sourcePath,
    userId,
    trackId,
    extension,
    mimeType,
    sizeBytes,
  }) {
    if (driver === "local") {
      const destination = path.join(directory, userId, `${trackId}.${extension}`);
      await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
      await rename(sourcePath, destination);
      return;
    }

    await client.send(new PutObjectCommand({
      Bucket: bucket,
      Key: objectKey(userId, trackId, extension),
      Body: createReadStream(sourcePath),
      ContentLength: sizeBytes,
      ContentType: mimeType,
    }));
    await unlink(sourcePath);
  }

  async function getAudioStream({ userId, trackId, extension }) {
    if (driver === "local") {
      return createReadStream(path.join(directory, userId, `${trackId}.${extension}`));
    }

    try {
      const response = await client.send(new GetObjectCommand({
        Bucket: bucket,
        Key: objectKey(userId, trackId, extension),
      }));
      if (!response.Body) {
        throw new AudioNotFoundError();
      }
      return response.Body;
    } catch (error) {
      if (isMissingObject(error)) {
        throw new AudioNotFoundError();
      }
      throw error;
    }
  }

  async function deleteAudio({ userId, trackId, extension }) {
    if (driver === "local") {
      try {
        await unlink(path.join(directory, userId, `${trackId}.${extension}`));
      } catch (error) {
        if (error.code !== "ENOENT") {
          throw error;
        }
      }
      return;
    }

    await client.send(new DeleteObjectCommand({
      Bucket: bucket,
      Key: objectKey(userId, trackId, extension),
    }));
  }

  return { deleteAudio, getAudioStream, storeAudio };
}
