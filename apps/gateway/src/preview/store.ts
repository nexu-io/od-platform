import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import { digest } from "../motion-metadata.ts";

export interface PreviewObjectStore {
  read(key: string): Promise<{ bytes: Uint8Array; revision: string } | undefined>;
  write(key: string, bytes: Uint8Array, expected?: string): Promise<boolean>;
  keys(prefix: string): Promise<string[]>;
  removeGraph(prefix: string): Promise<void>;
}

export function filePreviewStore(root: string): PreviewObjectStore {
  const read: PreviewObjectStore["read"] = async (key) => {
    try {
      const bytes = await readFile(join(root, key));
      return { bytes, revision: digest(bytes) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
  };
  return {
    read,
    async keys(prefix) {
      try {
        const entries = await readdir(join(root, prefix), { withFileTypes: true, recursive: true });
        return entries
          .filter((entry) => entry.isFile())
          .map((entry) => relative(root, join(entry.parentPath, entry.name)));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
      }
    },
    async removeGraph(prefix) {
      await rm(join(root, prefix), { recursive: true, force: true });
    },
    async write(key, bytes, expected) {
      const path = join(root, key);
      const lock = `${path}.lock`;
      await mkdir(dirname(path), { recursive: true });
      try {
        await mkdir(lock);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw error;
      }
      try {
        if ((await read(key))?.revision !== expected) return false;
        const pending = join(lock, "pending");
        await writeFile(pending, bytes);
        await rename(pending, path);
        return true;
      } finally {
        await rm(lock, { recursive: true, force: true });
      }
    },
  };
}

export function s3PreviewStore(client: Pick<S3Client, "send">, bucket: string): PreviewObjectStore {
  async function keys(prefix: string) {
    const found: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.send(
        new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: cursor }),
        { abortSignal: AbortSignal.timeout(10_000) },
      );
      for (const object of page.Contents ?? []) if (object.Key) found.push(object.Key);
      cursor = page.NextContinuationToken;
    } while (cursor);
    return found;
  }
  return {
    keys,
    async removeGraph(prefix) {
      const objects = await keys(prefix);
      for (let offset = 0; offset < objects.length; offset += 1000) {
        const result = await client.send(
          new DeleteObjectsCommand({
            Bucket: bucket,
            Delete: {
              Objects: objects.slice(offset, offset + 1000).map((Key) => ({ Key })),
              Quiet: true,
            },
          }),
          { abortSignal: AbortSignal.timeout(10_000) },
        );
        if (result.Errors?.length) throw new Error("Preview graph cleanup failed");
      }
    },
    async read(key) {
      try {
        const { Body, ETag } = await client.send(
          new GetObjectCommand({ Bucket: bucket, Key: key }),
          { abortSignal: AbortSignal.timeout(10_000) },
        );
        if (!Body || !ETag) throw new Error("Incomplete preview object");
        return { bytes: await Body.transformToByteArray(), revision: ETag };
      } catch (error) {
        if (error instanceof S3ServiceException && error.name === "NoSuchKey") return;
        throw error;
      }
    },
    async write(key, bytes, expected) {
      try {
        await client.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: bytes,
            ...(expected ? { IfMatch: expected } : { IfNoneMatch: "*" }),
          }),
          { abortSignal: AbortSignal.timeout(10_000) },
        );
        return true;
      } catch (error) {
        if (
          error instanceof S3ServiceException &&
          [409, 412].includes(error.$metadata.httpStatusCode ?? 0)
        )
          return false;
        throw error;
      }
    },
  };
}
