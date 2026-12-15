export function shellAssetPrefix(doc: Document = globalThis.document): string {
  const node = doc?.querySelector('script#od-public-registry[type="application/json"]');
  if (!node?.textContent) return "";
  try {
    const value: unknown = JSON.parse(node.textContent);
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
