import { posix } from "node:path";
import { motionServicePath, type MotionMount } from "./motion-mount.ts";

function owner(path: string, mount: MotionMount) {
  if (motionServicePath(path, mount)) return "service";
  if (path === mount.shellAssetPrefix || path.startsWith(mount.shellAssetPrefix + "/"))
    return "shell";
  if (path === mount.mountBase || path.startsWith(mount.mountBase + "/")) return "mount";
  return "upstream";
}

function consistentOwner(
  raw: string,
  mount: MotionMount,
  original: ReturnType<typeof owner>,
  mode: "url" | "collapsed",
) {
  let path = raw;
  for (let depth = 0; depth < 5; depth++) {
    const input = mode === "url" ? path : path.replace(/%2e/giu, ".");
    const normalized =
      mode === "url"
        ? URL.parse(input, mount.exitOrigin)?.pathname
        : posix.normalize(input.replaceAll("\\", "/"));
    if (!normalized || owner(normalized.toLowerCase(), mount) !== original) return false;
    if (mode === "collapsed" && original !== "upstream" && normalized !== input) return false;
    // Only ASCII escapes can introduce route delimiters or names. URL parsing re-escapes non-ASCII bytes.
    const decoded = normalized.replace(/%([0-7][\da-f])/giu, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
    if (decoded === normalized || decoded === path) return true;
    path = decoded;
  }
  return false;
}

export function gameFullSiteRoute(target: string, mount: MotionMount) {
  const raw = target.split("?", 1)[0] ?? "";
  if (Buffer.byteLength(raw) > 8192) return "too-long";
  if (!target.startsWith("/") || target.includes("#")) return "invalid";
  const original = owner(raw, mount);
  if (
    !consistentOwner(raw, mount, original, "url") ||
    !consistentOwner(raw, mount, original, "collapsed")
  )
    return "invalid";
  return original;
}
