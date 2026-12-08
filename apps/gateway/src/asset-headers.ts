import { getMimeType } from "hono/utils/mime";
import { IMMUTABLE_ASSET_CACHE } from "../../../registry/shell-assets.ts";

export function assetMimeType(path: string) {
  if (path.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (path.endsWith(".m4a")) return "audio/mp4";
  return getMimeType(path);
}

export function setAssetHeaders(headers: Headers, mime: string, cache = IMMUTABLE_ASSET_CACHE) {
  headers.set("Content-Type", mime);
  headers.set("Cache-Control", cache);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  if (mime.startsWith("image/svg+xml")) {
    headers.set("Content-Security-Policy", "sandbox; default-src 'none'");
  }
}
