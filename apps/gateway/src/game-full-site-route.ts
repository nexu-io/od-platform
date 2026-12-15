import { posix } from "node:path";
import { motionServicePath, type MotionMount } from "./motion-mount.ts";

function owner(path: string, mount: MotionMount) {
  if (motionServicePath(path, mount)) return "service";
  if (path === mount.shellAssetPrefix || path.startsWith(mount.shellAssetPrefix + "/"))
    return "shell";
  if (path === mount.mountBase || path.startsWith(mount.mountBase + "/")) return "mount";
  return "upstream";
}

function decodeLayer(path: string) {
  // URL parsing re-escapes non-ASCII bytes, which cannot introduce route delimiters or names.
  return path.replace(/%([0-7][\da-f])/giu, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

function consistentOwner(
  raw: string,
  mount: MotionMount,
  original: ReturnType<typeof owner>,
  mode: "url" | "collapsed" | "decode-first",
) {
  let path = raw;
  for (let depth = 0; depth < 5; depth++) {
    const input = mode === "decode-first" ? decodeLayer(path) : path;
    if (mode === "decode-first" && input === path) return true;
    if (owner(input.toLowerCase(), mount) !== original) return false;
    let normalized = input;
    if (mode !== "collapsed") {
      const url = URL.parse(input, mount.exitOrigin);
      if (!url || owner(url.pathname.toLowerCase(), mount) !== original) return false;
      if (mode === "url") normalized = url.pathname;
    }
    if (mode !== "url") {
      const slashes = input.replaceAll("\\", "/");
      const dots = slashes.replace(/%2e/giu, ".");
      if (dots !== slashes && owner(posix.normalize(slashes).toLowerCase(), mount) !== original)
        return false;
      const collapsed = posix.normalize(dots);
      if (owner(collapsed.toLowerCase(), mount) !== original) return false;
      if (original !== "upstream" && (collapsed !== dots || slashes !== input)) return false;
      if (mode === "collapsed") normalized = collapsed;
    }
    if (mode === "decode-first") {
      path = input;
    } else {
      const decoded = decodeLayer(normalized);
      if (decoded === normalized || decoded === path) return true;
      path = decoded;
    }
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
    !consistentOwner(raw, mount, original, "collapsed") ||
    !consistentOwner(raw, mount, original, "decode-first")
  )
    return "invalid";
  return original;
}
