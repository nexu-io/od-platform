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
import { selectedRelease, type ReleaseState } from "./pointers/model.ts";
import { checkMotionHost, readMotionHost, readMotionRelease } from "./motion-metadata.ts";

const noStore = { "Cache-Control": "no-store" };

export async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await readFile(file, "utf8")) as unknown;
}

export function releaseDirectory(root: string, version: string): string {
  return join(root, "releases", version);
}

export async function resolveMotion(
  root: string,
  shell: string,
  service: string | undefined,
  pointer: ReleaseState,
  legacy = false,
  app: string = MOTION_PRODUCT,
) {
  const active = selectedRelease(pointer);
  if (active === "b4") {
    if (app !== MOTION_PRODUCT) throw new Error("App has no approved release");
    return;
  }
  const [metadata, hostMetadata] = await Promise.all([
    readJson(join(releaseDirectory(root, active), "release.json")),
    readJson(join(shell, SHARED_BUILD_FILE)),
  ]);
  const host = readMotionHost(hostMetadata);
  if (!legacy && !pointer.hostFingerprint.includes(host.fingerprint))
    throw new Error("Motion host fingerprint is not approved by the pointer");
  const release = readMotionRelease(metadata, app);
  if (release.version !== active) throw new Error("Motion release version does not match pointer");
  checkMotionHost(release, host, service);
  return { release, host };
}

export async function activeMotion(root: string, shell: string, service: string | undefined) {
  try {
    const pointer = await readMotionFilePointer(root, MOTION_PRODUCT);
    return await resolveMotion(
      root,
      shell,
      service,
      pointer,
      pointer.audit.at(-1)?.source === "legacy",
    );
  } catch {
    return { mismatch: true } as const;
  }
}

export async function serveMotionFile(c: Context, root: string, app: string = MOTION_PRODUCT) {
  const [version, ...segments] = c.req.path.slice(appReleasePath(app).length).split("/");
  const file = segments.join("/");
  if (!isReleaseVersion(version) || !isReleaseFile(file)) return c.notFound();
  const mime = assetMimeType(file);
  if (!mime || /^(?:text\/html|application\/(?:xhtml|xml)|text\/xml)/i.test(mime)) {
    return c.notFound();
  }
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
