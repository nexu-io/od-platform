import { readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import type { Context } from "hono";
import { getMimeType } from "hono/utils/mime";
import {
  isReleaseFile,
  isReleaseVersion,
  MOTION_RELEASES_PATH,
  MOTION_PRODUCT,
  SHARED_BUILD_FILE,
} from "../../../registry/motion-delivery.ts";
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

export function readMotionPointer(root: string) {
  return readMotionFilePointer(root, MOTION_PRODUCT);
}

export async function activeMotion(root: string, shell: string, service: string | undefined) {
  try {
    const pointer = await readMotionPointer(root);
    const active = selectedRelease(pointer);
    if (active === "b4") return;
    const [metadata, hostMetadata] = await Promise.all([
      readJson(join(releaseDirectory(root, active), "release.json")),
      readJson(join(shell, SHARED_BUILD_FILE)),
    ]);
    const host = readMotionHost(hostMetadata);
    if (
      pointer.audit.at(-1)?.source !== "legacy" &&
      !pointer.hostFingerprint.includes(host.fingerprint)
    )
      throw new Error("Motion host fingerprint is not approved by the pointer");
    const release = readMotionRelease(metadata);
    if (release.version !== active)
      throw new Error("Motion release version does not match pointer");
    checkMotionHost(release, host, service);
    return { release, host };
  } catch {
    return { mismatch: true } as const;
  }
}

export async function serveMotionFile(c: Context, root: string) {
  const [version, ...segments] = c.req.path.slice(MOTION_RELEASES_PATH.length).split("/");
  const file = segments.join("/");
  if (!isReleaseVersion(version) || !isReleaseFile(file)) return c.notFound();
  const mime = motionMimeType(file);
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
  response.headers.set("Content-Type", mime);
  response.headers.set("Cache-Control", "public, max-age=31536000, immutable");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Cross-Origin-Resource-Policy", "same-origin");
  if (mime.startsWith("image/svg+xml")) {
    response.headers.set("Content-Security-Policy", "sandbox; default-src 'none'");
  }
  return response;
}

function motionMimeType(file: string) {
  if (file.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (file.endsWith(".m4a")) return "audio/mp4";
  return getMimeType(file);
}
