import crypto from "crypto";
import fs from "fs/promises";
import path from "path";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

const SAFE_STORAGE_KEY_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.bin$/i;

export class StorageNotFoundError extends Error {
  constructor(message = "Stored file not found") {
    super(message);
    this.name = "StorageNotFoundError";
  }
}

function getLocalStorageDir(): string {
  // Strictly outside public/ so files can never be served statically
  return path.resolve(process.cwd(), "storage", "uploads");
}

function assertValidStorageKey(storageKey: string): void {
  if (!SAFE_STORAGE_KEY_REGEX.test(storageKey)) {
    throw new Error("Invalid storage key format");
  }
}

function getS3Config(): {
  bucket: string;
  client: S3Client;
} | null {
  const bucket = process.env.S3_BUCKET?.trim();
  if (!bucket) {
    return null;
  }

  const region = process.env.S3_REGION?.trim() || "auto";
  const endpoint = process.env.S3_ENDPOINT?.trim() || undefined;
  const accessKeyId = process.env.S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY?.trim();
  const forcePathStyle = process.env.S3_FORCE_PATH_STYLE === "true";

  const client = new S3Client({
    region,
    endpoint,
    forcePathStyle,
    credentials:
      accessKeyId && secretAccessKey
        ? { accessKeyId, secretAccessKey }
        : undefined,
  });

  return { bucket, client };
}

export function generateStorageKey(): string {
  return `${crypto.randomUUID()}.bin`;
}

/**
 * Persists raw bytes privately in S3-compatible storage (when S3_BUCKET is set)
 * or in ./storage/uploads/<uuid>.bin outside public/.
 */
export async function putObject(
  storageKey: string,
  data: Buffer,
  contentType: string
): Promise<void> {
  assertValidStorageKey(storageKey);

  const s3 = getS3Config();
  if (s3) {
    await s3.client.send(
      new PutObjectCommand({
        Bucket: s3.bucket,
        Key: storageKey,
        Body: data,
        ContentType: contentType,
      })
    );
    return;
  }

  const dir = getLocalStorageDir();
  await fs.mkdir(dir, { recursive: true });
  const targetPath = path.join(dir, storageKey);
  await fs.writeFile(targetPath, data);
}

/**
 * Fetches raw bytes on the server for authorized streaming through Next.js API routes.
 * Never returns public or presigned URLs.
 */
export async function getObjectBytes(storageKey: string): Promise<Buffer> {
  assertValidStorageKey(storageKey);

  const s3 = getS3Config();
  if (s3) {
    try {
      const response = await s3.client.send(
        new GetObjectCommand({
          Bucket: s3.bucket,
          Key: storageKey,
        })
      );
      if (!response.Body) {
        throw new StorageNotFoundError();
      }
      const bytes = await response.Body.transformToByteArray();
      return Buffer.from(bytes);
    } catch (error) {
      if (error instanceof StorageNotFoundError) {
        throw error;
      }
      const code = (error as { name?: string })?.name;
      if (code === "NoSuchKey" || code === "NotFound") {
        throw new StorageNotFoundError();
      }
      throw error;
    }
  }

  const targetPath = path.join(getLocalStorageDir(), storageKey);
  try {
    return await fs.readFile(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      throw new StorageNotFoundError();
    }
    throw error;
  }
}

/**
 * Deletes an object from private storage. Ignores missing files.
 */
export async function deleteObject(storageKey: string): Promise<void> {
  assertValidStorageKey(storageKey);

  const s3 = getS3Config();
  if (s3) {
    await s3.client.send(
      new DeleteObjectCommand({
        Bucket: s3.bucket,
        Key: storageKey,
      })
    );
    return;
  }

  const targetPath = path.join(getLocalStorageDir(), storageKey);
  try {
    await fs.unlink(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw error;
    }
  }
}
