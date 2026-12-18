import { appReleasePath } from "../../../registry/motion-delivery.ts";

export const DESIGN_PRODUCT = "design";
const DESIGN_TEST_HOST = "apps-test.powerformer.net";
export type DesignTestAccess = (request: Request) => Promise<boolean>;

export const designPaths = [
  "/design",
  "/api/design",
  appReleasePath(DESIGN_PRODUCT).replace(/\/$/u, ""),
];
const forwardingHeaders = new Set([
  "accept",
  "content-type",
  "origin",
  "sec-fetch-site",
  "range",
  "if-range",
  "if-none-match",
  "if-modified-since",
  "x-od-request-id",
  "x-od-preview-scope-renewal",
]);

export function isDesignTestPath(path: string) {
  return designPaths.some((prefix) => path === prefix || path.startsWith(prefix + "/"));
}

export function isDesignTestHost(request: Request) {
  const url = new URL(request.url);
  return (
    url.host === DESIGN_TEST_HOST &&
    (url.protocol === "https:" || request.headers.get("x-forwarded-proto") === "https")
  );
}

export function designTestHeaders(headers: Headers, local?: URL) {
  for (const name of [...headers.keys()].filter((key) => !forwardingHeaders.has(key)))
    headers.delete(name);
  headers.set("x-forwarded-host", local?.host ?? DESIGN_TEST_HOST);
  headers.set("x-forwarded-proto", local ? "http" : "https");
}
