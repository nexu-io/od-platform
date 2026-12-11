import { readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import type { Context } from "hono";
import {
  isReleaseFile,
  isReleaseVersion,
  appReleasePath,
  MOTION_PRODUCT,
  SHARED_BUILD_FILE,
} from "../../../registry/motion-delivery.ts";
import { assetMimeType, setAssetHeaders } from "./asset-headers.ts";
import { readMotionFilePointer } from "./pointers/file.ts";
import { selectedRelease } from "./pointers/model.ts";
import { checkMotionHost, readMotionHost, readMotionRelease } from "./motion-metadata.ts";

const noStore = { "Cache-Control": "no-store" };

export async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await readFile(file, "utf8")) as unknown;
}

export function releaseDirectory(root: string, version: string): string {
  return join(root, "releases", version);
}

export type ReleaseMetadataReader = (version: string) => Promise<unknown>;

export async function resolveMotion(
  root: string | ReleaseMetadataReader,
  shell: string,
  service: string | undefined,
  target: { version: string; hostFingerprint: readonly string[]; legacy?: boolean; app?: string },
) {
  const { version: active, app = MOTION_PRODUCT } = target;
  if (active === "b4") {
    if (app !== MOTION_PRODUCT) throw new Error("App has no approved release");
    return;
  }
  const [metadata, hostMetadata] = await Promise.all([
    typeof root === "string"
      ? readJson(join(releaseDirectory(root, active), "release.json"))
      : root(active),
    readJson(join(shell, SHARED_BUILD_FILE)),
  ]);
  const host = readMotionHost(hostMetadata);
  if (!target.legacy && !target.hostFingerprint.includes(host.fingerprint))
    throw new Error("Motion host fingerprint is not approved by the pointer");
  const release = readMotionRelease(metadata, app);
  if (release.version !== active) throw new Error("Motion release version does not match pointer");
  checkMotionHost(release, host, service);
  return { release, host };
}

export async function activeMotion(root: string, shell: string, service: string | undefined) {
  try {
    const pointer = await readMotionFilePointer(root, MOTION_PRODUCT);
    return await resolveMotion(root, shell, service, {
      version: selectedRelease(pointer),
      hostFingerprint: pointer.hostFingerprint,
      legacy: pointer.audit.at(-1)?.source === "legacy",
    });
  } catch {
    return { mismatch: true } as const;
  }
}

export function releaseFileRequest(path: string, app: string) {
  const [version, ...segments] = path.slice(appReleasePath(app).length).split("/");
  const file = segments.join("/");
  if (!isReleaseVersion(version) || !isReleaseFile(file)) return;
  const mime = assetMimeType(file);
  if (!mime || /^(?:text\/html|application\/(?:xhtml|xml)|text\/xml)/i.test(mime)) return;
  return { version, file, mime };
}

export async function serveMotionFile(c: Context, root: string, app: string = MOTION_PRODUCT) {
  const request = releaseFileRequest(c.req.path, app);
  if (!request) return c.notFound();
  const { version, file, mime } = request;
  let path: string;
  try {
    const base = join(await realpath(root), "releases", version, "files");
    path = join(base, file);
    if ((await realpath(path)) !== path || !(await stat(path)).isFile()) return c.notFound();
  } catch {
    return c.notFound();
  }
  const response = await serveStatic({ path })(c, async () => {});
  if (!response?.ok) return c.text("404 Not Found", 404, noStore);
  setAssetHeaders(response.headers, mime);
  return response;
}
