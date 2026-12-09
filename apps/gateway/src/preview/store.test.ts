import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3ServiceException,
  type S3Client,
} from "@aws-sdk/client-s3";
import { expect, it, vi } from "vitest";
import { s3PreviewStore } from "./store.ts";

type Command = GetObjectCommand | PutObjectCommand | DeleteObjectsCommand | ListObjectsV2Command;

it("uses conditional S3 writes for immutable assets and revision-bound records", async () => {
  const send = vi.fn<(command: Command) => Promise<unknown>>();
  const store = s3PreviewStore({ send } as unknown as Pick<S3Client, "send">, "preview-only");
  const bytes = Buffer.from("fixture");
  send.mockResolvedValueOnce({ ETag: '"revision-1"' });
  expect(await store.write("records/fixture.json", bytes)).toBe(true);
  expect(send.mock.calls[0]?.[0].input).toMatchObject({
    Bucket: "preview-only",
    Key: "records/fixture.json",
    IfNoneMatch: "*",
  });
  send.mockResolvedValueOnce({
    ETag: '"revision-1"',
    Body: { transformToByteArray: async () => bytes },
  });
  expect(await store.read("records/fixture.json")).toEqual({ bytes, revision: '"revision-1"' });
  send.mockRejectedValueOnce(
    new S3ServiceException({
      name: "PreconditionFailed",
      $fault: "client",
      $metadata: { httpStatusCode: 412 },
    }),
  );
  expect(await store.write("records/fixture.json", bytes, '"revision-1"')).toBe(false);
  expect(send.mock.calls[2]?.[0].input).toMatchObject({ IfMatch: '"revision-1"' });
  send.mockRejectedValueOnce(
    new S3ServiceException({
      name: "NoSuchKey",
      $fault: "client",
      $metadata: { httpStatusCode: 404 },
    }),
  );
  expect(await store.read("records/absent.json")).toBeUndefined();
});

it("lists and deletes only the requested retired preview graph prefix", async () => {
  const send = vi.fn<(command: Command) => Promise<unknown>>();
  const store = s3PreviewStore({ send } as unknown as Pick<S3Client, "send">, "preview-only");
  const prefix = "graphs/od-pr-fixture-1.powerformer.net/sha/";
  const objects = [{ Key: `${prefix}hash1` }, { Key: `${prefix}hash2` }];
  send
    .mockResolvedValueOnce({ Contents: [objects[0]], NextContinuationToken: "next" })
    .mockResolvedValueOnce({ Contents: [objects[1]] })
    .mockResolvedValueOnce({});
  await store.removeGraph(prefix);
  expect(send.mock.calls[0]?.[0]).toBeInstanceOf(ListObjectsV2Command);
  expect(send.mock.calls[0]?.[0].input).toMatchObject({ Prefix: prefix });
  expect(send.mock.calls[1]?.[0].input).toMatchObject({
    Prefix: prefix,
    ContinuationToken: "next",
  });
  expect(send.mock.calls[2]?.[0]).toBeInstanceOf(DeleteObjectsCommand);
  expect(send.mock.calls[2]?.[0].input).toMatchObject({
    Bucket: "preview-only",
    Delete: { Objects: objects },
  });
});
