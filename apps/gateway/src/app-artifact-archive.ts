import { overlay } from "../../../registry/game-test-overlay.ts";
import {
  isProductionApp,
  production,
  productionApp,
} from "../../../registry/production-release.ts";
import { signedRelease } from "./production-release.ts";
import type { Context } from "hono";
import {
  APP_RELEASE_METADATA_LIMIT,
  MOTION_PRODUCT,
  TEST_MOTION_PARTITION,
  TEST_APP_ARCHIVE_PREFIX,
  isReleaseVersion,
  isReleaseFile,
} from "../../../registry/motion-delivery.ts";
import {
  STAGING_APP_ARCHIVE_PREFIX,
  stagingMetadataMatches,
} from "../../../registry/staging-release.ts";
import type { GatewayOptions } from "./app.ts";
import type { AssetArchive } from "./asset-archive.ts";
import { digest, readMotionRelease, type MotionRelease } from "./motion-metadata.ts";
import { releaseFileRequest } from "./motion-store.ts";

const cacheLimit = 32;

export function archiveProducts(
  options: GatewayOptions,
  prod: string[] | undefined,
  localMotion: boolean,
) {
  const { registry, deployment, appArchive, appStore, motionStore } = options;
  const apps = registry.appDelivery ?? [];
  if (registry.motionTestPartition !== undefined) {
    if (
      registry.motionDelivery !== "import-map" ||
      registry.motionTestPartition !== TEST_MOTION_PARTITION ||
      !options.mount?.production ||
      options.mount.exitOrigin !== overlay.origin ||
      deployment !== "test" ||
      !appArchive ||
      appStore ||
      motionStore ||
      prod
    )
      throw new Error("Invalid Test Motion archive settings");
    return [MOTION_PRODUCT, ...apps];
  }
  if (!prod && registry.motionDelivery && !localMotion)
    throw new Error("motionDelivery requires OD_MOTION_STORE and OD_SHELL_DIR");
  return prod ?? apps;
}

export function isAppArchivePath(path: string, prefix: string) {
  if (!path.startsWith("/" + prefix)) return false;
  const [app, version, ...parts] = path.slice(prefix.length + 1).split("/");
  const file = parts.join("/");
  return (
    (prefix !== production.prefix || isProductionApp(app ?? "")) &&
    /^[a-z0-9][a-z0-9-]{0,63}$/.test(app ?? "") &&
    isReleaseVersion(version) &&
    ((prefix === TEST_APP_ARCHIVE_PREFIX &&
      app === "design" &&
      parts[0] === "frames" &&
      isReleaseVersion(parts[1]) &&
      isReleaseFile(parts.slice(2).join("/"))) ||
      file === "release.json" ||
      (file.startsWith("files/") && isReleaseFile(file.slice(6))))
  );
}

class MetadataUnavailable extends Error {
  readonly status: 404 | 503;
  constructor(status: 404 | 503) {
    super("App release metadata unavailable");
    this.status = status;
  }
}

export function appArtifactArchive(
  archive: AssetArchive,
  app: string,
  archivePrefix = TEST_APP_ARCHIVE_PREFIX,
  keys?: (app: string) => Promise<string>,
  frames?: ReadonlyMap<string, string>,
) {
  const prod = archivePrefix === production.prefix;
  if (prod) productionApp(app);
  const cache = new Map<string, Promise<MotionRelease>>();
  const prefix = "/" + archivePrefix + app + "/";
  async function fetchRelease(version: string) {
    const path = prefix + version + "/release.json";
    const response = await archive(
      new Request("http://archive.invalid" + path, { signal: AbortSignal.timeout(4_000) }),
      path,
    );
    if (!response.ok) throw new MetadataUnavailable(response.status === 404 ? 404 : 503);
    const length = Number(response.headers.get("Content-Length"));
    if (!Number.isSafeInteger(length) || length <= 0 || length > APP_RELEASE_METADATA_LIMIT) {
      await response.body?.cancel();
      throw new MetadataUnavailable(503);
    }
    const metadata: unknown = await response.json();
    if (!stagingMetadataMatches(metadata, archivePrefix === STAGING_APP_ARCHIVE_PREFIX))
      throw new MetadataUnavailable(503);
    const release = prod
      ? await signedRelease(metadata, app, keys)
      : readMotionRelease(metadata, app);
    if (release.version !== version) throw new MetadataUnavailable(503);
    if (frames && app === "design") {
      const file = "frame-release.json";
      const expected = release.files[file];
      if (!expected) throw new MetadataUnavailable(503);
      const framePath = prefix + version + "/files/" + file;
      const descriptor = await archive(
        new Request("http://archive.invalid" + framePath, { signal: AbortSignal.timeout(4000) }),
        framePath,
      );
      const size = Number(descriptor.headers.get("content-length"));
      if (!descriptor.ok || !Number.isSafeInteger(size) || size <= 0 || size > 1024) {
        await descriptor.body?.cancel();
        throw new MetadataUnavailable(503);
      }
      const data = await descriptor.text();
      if (digest(data) !== expected || !frames.has(JSON.parse(data).revision))
        throw new MetadataUnavailable(503);
    }
    return release;
  }
  function read(version: string): Promise<MotionRelease> {
    if (!isReleaseVersion(version)) return Promise.reject(new MetadataUnavailable(404));
    const pending = cache.get(version);
    if (pending) return pending;
    const next = fetchRelease(version);
    cache.set(version, next);
    if (cache.size > cacheLimit) cache.delete(cache.keys().next().value!);
    void next.catch(() => {
      if (cache.get(version) === next) cache.delete(version);
    });
    return next;
  }
  async function serve(c: Context) {
    const request = releaseFileRequest(c.req.path, app);
    if (!request) return c.notFound();
    const { version, file } = request;
    try {
      const release = await read(version);
      if (!Object.hasOwn(release.files, file)) return c.notFound();
      const response = await archive(c.req.raw, prefix + version + "/files/" + file);
      if (
        prod &&
        response.ok &&
        response.headers.get("x-amz-checksum-sha256") !==
          Buffer.from(release.files[file]!, "hex").toString("base64")
      ) {
        await response.body?.cancel();
        throw new MetadataUnavailable(503);
      }
      return response;
    } catch (error) {
      return c.text(
        "App release unavailable",
        error instanceof MetadataUnavailable ? error.status : 503,
        { "Cache-Control": "no-store" },
      );
    }
  }
  return { read, serve };
}
