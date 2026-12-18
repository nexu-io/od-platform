export function shellAssetPrefix(doc: Document = globalThis.document): string {
  const node = doc?.querySelector('script#od-public-registry[type="application/json"]');
  if (!node?.textContent) return "";
  try {
    const value: unknown = JSON.parse(node.textContent);
    if (
      value &&
      typeof value === "object" &&
      "studio" in value &&
      "serviceBase" in value &&
      typeof value.studio === "string" &&
      typeof value.serviceBase === "string" &&
      /^\/studio\/_api\/(?:game|motion)$/u.test(value.serviceBase) &&
      value.serviceBase === "/studio/_api/" + value.studio &&
      "exitOrigin" in value &&
      typeof value.exitOrigin === "string" &&
      value.exitOrigin.startsWith("https://") &&
      doc.location?.origin === value.exitOrigin &&
      (doc.location.pathname === "/studio/" + value.studio ||
        doc.location.pathname.startsWith("/studio/" + value.studio + "/"))
    )
      return value.serviceBase;
    if (
      value &&
      typeof value === "object" &&
      "shellAssetPrefix" in value &&
      value.shellAssetPrefix === "/motion/_shell"
    )
      return value.shellAssetPrefix;
  } catch {
    // fail-open: A malformed inline registry cannot select a custom gateway prefix.
    return "";
  }
  return "";
}
