import { motionServicePath, type MotionMount } from "./motion-mount.ts";

function owner(path: string, mount: MotionMount) {
  if (motionServicePath(path, mount)) return "service";
  if (path === mount.shellAssetPrefix || path.startsWith(mount.shellAssetPrefix + "/"))
    return "shell";
  if (path === mount.mountBase || path.startsWith(mount.mountBase + "/")) return "mount";
  return "upstream";
}

function decodedPath(raw: string) {
  let path = raw;
  for (let depth = 0; depth < 5; depth++) {
    const decoded = path.replace(/%([\da-f]{2})/giu, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
    if (decoded === path) return path.replaceAll("\\", "/").toLowerCase();
    path = decoded;
  }
}

function canonicalPath(raw: string) {
  if (raw.includes("//") || raw.includes("\\") || /\/\.{1,2}(?:\/|$)/u.test(raw)) return false;
  for (const match of raw.matchAll(/%([\da-f]{2})?/giu)) {
    if (!match[1]) return false;
    const byte = String.fromCharCode(Number.parseInt(match[1], 16));
    if (/[A-Za-z0-9._~/%\\-]/u.test(byte)) return false;
  }
  return true;
}

export function gameFullSiteRoute(target: string, mount: MotionMount) {
  const raw = target.split("?", 1)[0] ?? "";
  if (Buffer.byteLength(raw) > 8192) return "too-long";
  if (!target.startsWith("/") || target.includes("#")) return "invalid";
  const decoded = decodedPath(raw);
  if (decoded === undefined) return "invalid";
  // Every reserved path contains the mount. Decoding can add separators and dot removal can drop segments, but neither joins segments.
  if (!(decoded + "/").includes(mount.mountBase.toLowerCase() + "/")) return "upstream";
  if (!canonicalPath(raw)) return "invalid";
  const original = owner(raw, mount);
  return owner(raw.toLowerCase(), mount) === original ? original : "invalid";
}
