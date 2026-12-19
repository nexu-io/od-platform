import { posix } from "node:path";
import { gameStudioPath, ogsdApi, ogsdBase } from "../../../registry/ogsd-game.ts";
import { motionServicePath, type MotionMount } from "./motion-mount.ts";

function owner(path: string, mount: MotionMount) {
  if (mount.ogsdGame && (gameStudioPath(path) || path.startsWith(ogsdApi + "/"))) return "studio";
  if (motionServicePath(path, mount)) return "service";
  if (path === mount.shellAssetPrefix || path.startsWith(mount.shellAssetPrefix + "/"))
    return "shell";
  if (path === mount.mountBase || path.startsWith(mount.mountBase + "/")) return "mount";
  return "upstream";
}

function decodedPath(raw: string) {
  let path = raw;
  for (let depth = 0; depth < 5; depth++) {
    path = path.replace(/[\t\n\r]/gu, "");
    const decoded = path.replace(/%([\da-f]{2})/giu, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
    if (decoded === path) {
      return path
        .split(/[\\/?#]/u)
        .map((part) => {
          let end = part.length;
          while (end > 0 && part.charCodeAt(end - 1) <= 0x20) end--;
          return part.slice(0, end);
        })
        .join("/")
        .toLowerCase();
    }
    path = decoded;
  }
}

function asciiControl(code: number) {
  return code < 0x20 || code === 0x7f;
}

function canonicalPath(raw: string) {
  if (raw.endsWith(" ") || raw.endsWith("%20") || /%25[\da-f]{2}/iu.test(raw)) return false;
  for (let i = 0; i < raw.length; i++) {
    if (asciiControl(raw.charCodeAt(i))) return false;
  }
  if (raw.includes("//") || raw.includes("\\") || /\/\.{1,2}(?:\/|$)/u.test(raw)) return false;
  for (const match of raw.matchAll(/%([\da-f]{2})?/giu)) {
    if (!match[1]) return false;
    const byte = Number.parseInt(match[1], 16);
    if (asciiControl(byte) || /[A-Za-z0-9._~/#?\\-]/u.test(String.fromCharCode(byte))) return false;
  }
  return true;
}

export function gameFullSiteRoute(target: string, mount: MotionMount) {
  return checkedRoute(
    target,
    [mount.mountBase.toLowerCase(), ...(mount.ogsdGame ? [ogsdApi, ogsdBase] : [])],
    (path) => owner(path, mount),
  );
}

export function checkedRoute<T extends string>(
  target: string,
  bases: string[],
  classify: (path: string) => T,
  roots: readonly string[] = [],
) {
  const raw = target.split("?", 1)[0] ?? "";
  if (Buffer.byteLength(raw) > 8192) return "too-long";
  if (!target.startsWith("/") || target.includes("#")) return "invalid";
  const decoded = decodedPath(raw);
  if (decoded === undefined) return "invalid";
  // URL parsing can rejoin split escapes at each pass and trim any segment exposed at the end by dot removal or delimiters.
  const segments = decoded + "/";
  const normalized = posix.normalize(decoded) + "/";
  if (
    !bases.some((base) => segments.includes(base + "/") || normalized.includes(base + "/")) &&
    !roots.some((root) => segments.startsWith(root + "/") || normalized.startsWith(root + "/"))
  )
    return "upstream";
  if (!canonicalPath(raw)) return "invalid";
  const original = classify(raw);
  return classify(raw.toLowerCase()) === original ? original : "invalid";
}
