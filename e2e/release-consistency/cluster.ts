import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type APIRequestContext, type APIResponse } from "@playwright/test";
import { RELEASE_DIGEST, RELEASE_HEADER } from "../../registry/release.ts";
import { localArchiveEnv, releaseConsistency } from "../env.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const localstack =
  "localstack/localstack:4.14.0@sha256:3ebc37595918b8accb852f8048fef2aff047d465167edd655528065b07bc364a";
const bucket = "od-release-consistency";
const port = [8787, 8788] as const;
type Version = "A" | "B";
type Slot = 0 | 1;
type Manifest = { assets: Record<string, string>; schema: number };

function docker(...args: string[]) {
  return execFileSync("docker", args, { encoding: "utf8", timeout: 120_000 }).trim();
}

export async function createCluster(http: APIRequestContext) {
  const scratch = mkdtempSync(join(tmpdir(), "od-release-"));
  const prefix = `od-release-${scratch.split("/").at(-1)}`.toLowerCase();
  const archive = `${prefix}-archive`;
  const names = [`${prefix}-0`, `${prefix}-1`] as const;
  const versions = new Map<Slot, Version>();
  const releases = new Map<
    Version,
    { image: string; digest: string; manifest: Manifest; files: string }
  >();
  let next: Slot = 0;
  let documentSlot: Slot | undefined;
  let assetSlot: Slot | undefined;
  const upstreams: number[] = [];
  const proxy = createServer((incoming, outgoing) => {
    const slot = incoming.url?.startsWith("/assets/") ? assetSlot : documentSlot;
    const preferred = slot ?? next;
    const selected = versions.has(preferred) ? preferred : preferred === 0 ? 1 : 0;
    if (!versions.has(selected)) {
      outgoing.writeHead(503);
      outgoing.end();
      return;
    }
    if (slot === undefined) next = next === 0 ? 1 : 0;
    const remote = request(
      {
        hostname: "127.0.0.1",
        port: upstreams[selected],
        path: incoming.url,
        method: incoming.method,
        headers: incoming.headers,
      },
      (response) => {
        outgoing.writeHead(response.statusCode ?? 502, response.headers);
        response.on("error", (error) => outgoing.destroy(error));
        response.pipe(outgoing);
      },
    );
    remote.on("error", (error) => {
      if (outgoing.headersSent) {
        outgoing.destroy(error);
        return;
      }
      outgoing.writeHead(502);
      outgoing.end();
    });
    incoming.pipe(remote);
  });
  let endpoint: string;
  const aws = (...args: string[]) =>
    execFileSync("aws", ["--endpoint-url", endpoint, "s3api", ...args], {
      env: localArchiveEnv(endpoint, bucket),
      encoding: "utf8",
      timeout: 60_000,
    });
  function publishedPort(containerPort: number) {
    const address = docker("port", archive, `${containerPort}/tcp`);
    return Number(address.split(":").at(-1));
  }
  function stop(slot: Slot) {
    if (!versions.has(slot)) return;
    docker("rm", "-f", names[slot]);
    versions.delete(slot);
  }
  async function close() {
    proxy.closeAllConnections();
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
    for (const name of [...names, archive]) {
      try {
        docker("rm", "-f", name);
      } catch (error) {
        console.warn("Container cleanup:", String(error));
      }
    }
    rmSync(scratch, { recursive: true, force: true });
  }
  try {
    writeFileSync(join(scratch, "registry.json"), JSON.stringify({ products: [] }));
    writeFileSync(join(scratch, "identity"), "localstack-repro");
    docker(
      "run",
      "-d",
      "--name",
      archive,
      "-p",
      "127.0.0.1::4566",
      "-p",
      "127.0.0.1::8787",
      "-p",
      "127.0.0.1::8788",
      "-e",
      "SERVICES=s3,sts",
      localstack,
    );
    endpoint = `http://127.0.0.1:${publishedPort(4566)}`;
    upstreams.push(...port.map(publishedPort));
    await expect
      .poll(
        () => {
          try {
            aws("list-buckets");
            return true;
          } catch (error) {
            return String(error);
          }
        },
        { timeout: 60_000 },
      )
      .toBe(true);
    aws("create-bucket", "--bucket", bucket);
    aws(
      "put-bucket-versioning",
      "--bucket",
      bucket,
      "--versioning-configuration",
      "Status=Enabled",
    );
    for (const [index, version] of (["A", "B"] as const).entries()) {
      const image = releaseConsistency.images[index];
      const digest = releaseConsistency.digests[index];
      if (!image || !digest || !RELEASE_DIGEST.test(digest))
        throw new Error("Expected two built gateway images and their digests");
      const files = join(scratch, version);
      mkdirSync(files);
      const container = docker("create", image);
      try {
        docker("cp", `${container}:/app/shell/assets`, files);
        docker("cp", `${container}:/app/release-manifest.json`, files);
      } finally {
        docker("rm", container);
      }
      const manifest = JSON.parse(
        readFileSync(join(files, "release-manifest.json"), "utf8"),
      ) as Manifest;
      releases.set(version, { image, digest, manifest, files });
    }
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  } catch (error) {
    await close();
    throw error;
  }
  const origin = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;

  function release(version: Version) {
    return releases.get(version)!;
  }
  function publish(version: Version) {
    const { files, digest, manifest } = release(version);
    const result = execFileSync(
      process.execPath,
      [join(root, "scripts/archive-gateway-assets.ts"), files, digest],
      {
        env: localArchiveEnv(endpoint, bucket),
        encoding: "utf8",
        timeout: 120_000,
      },
    );
    console.log(result.trim());
    const archived = join(scratch, "archived.json");
    aws(
      "get-object",
      "--bucket",
      bucket,
      "--key",
      `assets/.od-releases/${digest}/manifest.json`,
      archived,
    );
    expect(JSON.parse(readFileSync(archived, "utf8"))).toEqual({ ...manifest, releaseId: digest });
  }
  async function replace(slot: Slot, version: Version) {
    stop(slot);
    const { image, digest } = release(version);
    docker(
      "run",
      "-d",
      "--name",
      names[slot],
      "--network",
      `container:${archive}`,
      "-e",
      `PORT=${port[slot]}`,
      "-e",
      `OD_RELEASE_DIGEST=${digest}`,
      "-e",
      `OD_ASSET_ARCHIVE_BUCKET=${bucket}`,
      "-e",
      "OD_ASSET_ARCHIVE_REGION=us-east-1",
      "-e",
      "AWS_ENDPOINT_URL=http://127.0.0.1:4566",
      "-e",
      "AWS_ROLE_ARN=arn:aws:iam::000000000000:role/od-test",
      "-e",
      "AWS_WEB_IDENTITY_TOKEN_FILE=/tmp/od-identity",
      "-e",
      "OD_REGISTRY_PATH=/tmp/od-registry.json",
      "-v",
      `${join(scratch, "registry.json")}:/tmp/od-registry.json:ro`,
      "-v",
      `${join(scratch, "identity")}:/tmp/od-identity:ro`,
      image,
    );
    await expect
      .poll(
        async () => {
          try {
            const response = await http.get(`http://127.0.0.1:${upstreams[slot]}/readyz`);
            return response.ok() && response.headers()[RELEASE_HEADER];
          } catch (error) {
            return String(error);
          }
        },
        { timeout: 30_000 },
      )
      .toBe(digest);
    versions.set(slot, version);
  }
  function direct(slot: Slot, path: string) {
    return `http://127.0.0.1:${upstreams[slot]}/${path}`;
  }
  function route(document: Slot | undefined, assets: Slot | undefined = document) {
    documentSlot = document;
    assetSlot = assets;
  }

  function uniqueAsset(version: Version, locale: string) {
    const other = release(version === "A" ? "B" : "A").manifest.assets;
    const entries = Object.keys(release(version).manifest.assets).filter(
      (key) => key.startsWith(`assets/${locale}-`) && !Object.hasOwn(other, key),
    );
    expect(entries).toHaveLength(1);
    return entries[0]!;
  }

  async function checkAssets(keep: readonly Version[] = ["A", "B"]) {
    const start = performance.now();
    const all = Object.assign(
      {},
      ...keep.map((version) => release(version).manifest.assets),
    ) as Record<string, string>;
    for (const slot of [0, 1] as const) {
      await checkReplicaAssets(all, release(versions.get(slot)!).digest, (key) =>
        http.get(direct(slot, key)),
      );
    }
    console.log(
      `Verified ${Object.keys(all).length} immutable assets on both replicas in ${Math.round(performance.now() - start)} ms`,
    );
    return Object.keys(all).length;
  }

  function expire(version: Version) {
    const active = release(version === "A" ? "B" : "A").manifest.assets;
    const retired = Object.keys(release(version).manifest.assets).filter(
      (key) => !Object.hasOwn(active, key),
    );
    aws(
      "delete-objects",
      "--bucket",
      bucket,
      "--delete",
      JSON.stringify({
        Objects: retired.map((Key) => ({ Key })),
      }),
    );
    return retired;
  }

  function checkVersions() {
    const listing = JSON.parse(aws("list-object-versions", "--bucket", bucket)) as {
      Versions: { Key: string }[];
    };
    const keys = new Set(listing.Versions.map(({ Key }) => Key));
    expect(listing.Versions).toHaveLength(keys.size);
    expect(keys.size).toBe(
      new Set([
        ...Object.keys(release("A").manifest.assets),
        ...Object.keys(release("B").manifest.assets),
      ]).size + 2,
    );
  }

  return {
    origin,
    release,
    publish,
    replace,
    route,
    uniqueAsset,
    checkAssets,
    expire,
    checkVersions,
    close,
  };
}

export async function checkReplicaAssets(
  assets: Record<string, string>,
  digest: string,
  read: (key: string) => Promise<Pick<APIResponse, "status" | "headers" | "body">>,
) {
  const entries = Object.entries(assets);
  const batchSize = 4;
  for (let index = 0; index < entries.length; index += batchSize) {
    const results = await Promise.allSettled(
      entries.slice(index, index + batchSize).map(async ([key, expected]) => {
        const response = await read(key);
        expect(response.status(), key).toBe(200);
        expect(response.headers()[RELEASE_HEADER], key).toBe(digest);
        const hash = createHash("sha256")
          .update(await response.body())
          .digest("hex");
        expect(hash, key).toBe(expected);
      }),
    );
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
  }
}
