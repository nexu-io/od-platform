import {
  isInAppPath,
  isPlainObject,
  isProductManifest,
  isProductName,
} from "@opendesignai/contracts";
import { readResponse, requestService } from "../service.ts";
import type { ProductLoader, ProductSource } from "./sources.ts";

export async function loadDevProducts(
  send: typeof fetch = fetch,
  importEntry: (entryUrl: string) => Promise<unknown> = (entryUrl) =>
    import(/* @vite-ignore */ entryUrl),
): Promise<ProductLoader> {
  const response = await requestService(
    "/__od/dev/products.json",
    { signal: AbortSignal.timeout(5_000) },
    send,
  );
  const payload = response?.ok ? await readResponse(response) : null;
  const sources = new Map<string, ProductSource>();
  if (isPlainObject(payload) && Array.isArray(payload.products)) {
    const { devRuntimeVersion, contractsVersion } = payload;
    for (const entry of payload.products as unknown[]) {
      if (!isPlainObject(entry)) continue;
      const { manifest, entryUrl, manifestPath } = entry;
      if (!isPlainObject(manifest) || !isInAppPath(entryUrl)) continue;
      const { name } = manifest;
      if (typeof name !== "string" || !isProductName(name) || sources.has(name)) continue;
      // Keep named invalid manifests so negotiation can explain the refusal on their routes.
      const expose = isProductManifest(manifest) ? manifest.od.app?.mount.expose : undefined;
      sources.set(name, {
        kind: "dev",
        manifest,
        dev: {
          devRuntimeVersion: typeof devRuntimeVersion === "string" ? devRuntimeVersion : undefined,
          contractsVersion: typeof contractsVersion === "string" ? contractsVersion : undefined,
          manifestPath: typeof manifestPath === "string" ? manifestPath : "open-design.json",
        },
        async load(requested) {
          if (requested !== expose)
            throw new Error(`The dev manifest does not expose ${requested}`);
          return importEntry(entryUrl);
        },
      });
    }
  }
  return { sourceFor: (entry) => sources.get(entry.name) };
}
