import { readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import type { Context } from "hono";
import { getMimeType } from "hono/utils/mime";
import {
  isRecord,
  isReleaseFile,
  isReleaseVersion,
  MOTION_RELEASES_PATH,
  SHARED_BUILD_FILE,
} from "../../../registry/motion-delivery.ts";
import { checkMotionHost, readMotionHost, readMotionRelease } from "./motion-metadata.ts";

const noStore = { "Cache-Control": "no-store" };

export interface MotionPointer {
  schema: 1;
  active: string | null;
  audit: {
    from: string | null;
    to: string | null;
    at: string;
    actor: string;
    reason: string;
    hosts?: string[];
  }[];
}

export async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await readFile(file, "utf8")) as unknown;
}

export function releaseDirectory(root: string, version: string): string {
  return join(root, "releases", version);
}

function isTarget(target: unknown): target is string | null {
  return target === null || isReleaseVersion(target);
}

export async function readMotionPointer(root: string): Promise<MotionPointer> {
  let value: unknown;
  try {
    value = await readJson(join(root, "pointer.json"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { schema: 1, active: null, audit: [] };
    }
    throw error;
  }
  if (
    !isRecord(value) ||
    value.schema !== 1 ||
    !isTarget(value.active) ||
    !Array.isArray(value.audit)
  ) {
    throw new Error("Invalid Motion release pointer");
  }
  let active: string | null = null;
  for (const entry of value.audit as unknown[]) {
    if (
      !isRecord(entry) ||
      entry.from !== active ||
      !isTarget(entry.to) ||
      typeof entry.at !== "string" ||
      !Number.isFinite(Date.parse(entry.at)) ||
      typeof entry.actor !== "string" ||
      typeof entry.reason !== "string" ||
      (entry.hosts !== undefined &&
        (!Array.isArray(entry.hosts) || !entry.hosts.every(isReleaseVersion)))
    ) {
      throw new Error("Invalid Motion release audit");
    }
    active = entry.to;
  }
  if (active !== value.active) throw new Error("Motion pointer and audit disagree");
  return value as unknown as MotionPointer;
}

export async function activeMotion(root: string, shell: string, service: string | undefined) {
  try {
    const { active } = await readMotionPointer(root);
    if (!active) return;
    const [metadata, hostMetadata] = await Promise.all([
      readJson(join(releaseDirectory(root, active), "release.json")),
      readJson(join(shell, SHARED_BUILD_FILE)),
    ]);
    const host = readMotionHost(hostMetadata);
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
