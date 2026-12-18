import { reservedMountPath, within } from "../../../../registry/studio.ts";

export function studioDocumentPath(path: string, base: string) {
  if (!within(path, base)) return false;
  const suffix = path.slice(base.length);
  if (/\/\/|%(?:2e|2f|5c|25|0[ad]|00)/iu.test(suffix)) return false;
  try {
    return !reservedMountPath(decodeURIComponent(suffix));
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
    return false;
  }
}
