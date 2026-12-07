/**
 * Where a product's code comes from. One interface covers the loading modes of the
 * architecture plan, which name the mount module the same way (`od.app.mount.expose`):
 *
 * - `package` (B4, build-time composition, implemented here): the product package is part of
 *   the shell's build; its manifest is read at build time (`vite/compose.ts`).
 * - `dev`: the development server supplies the manifest and a same-origin module URL.
 * - `remote` (B7, module federation, not implemented): the registry entry will point at a
 *   remote's entry, and the registry pipeline, which negotiates before it moves a version
 *   pointer, will publish the manifest with it, so the shell still has the manifest before it
 *   loads any product code.
 *
 * A loader turns an enabled registry entry into a source. The shell asks its loaders in order
 * and uses the first source; B7 puts the remote loader first.
 */
/** An enabled product as the registry describes it (`PublicRegistry`). */
export interface RegistryProduct {
  name: string;
  features?: Readonly<Record<string, boolean>>;
}

export interface ProductSource {
  kind: "package" | "remote" | "dev";
  dev?: {
    devRuntimeVersion: string | undefined;
    contractsVersion: string | undefined;
    manifestPath: string;
  };
  /** The product's `open-design.json`, known before its code loads; checked by negotiation. */
  manifest: unknown;
  /** Loads the module `od.app.mount.expose` names (`./App`). */
  load(expose: string): Promise<unknown>;
  stream?: { expose: string; load: () => Promise<unknown> };
}

export interface ProductLoader {
  sourceFor(entry: RegistryProduct): ProductSource | undefined;
}

/** A composed package, as `virtual:od-products` lists it. */
export interface PackageProduct {
  packageName: string;
  manifest: unknown;
  load: () => Promise<unknown>;
  stream?: ProductSource["stream"];
}

/** Products built into the shell, by manifest `name`. */
export function packageLoader(products: readonly PackageProduct[]): ProductLoader {
  const byName = new Map<string, ProductSource>();
  for (const product of products) {
    const manifest = product.manifest as {
      name?: unknown;
      od?: { app?: { mount?: { expose?: unknown } } };
    };
    if (typeof manifest.name !== "string") continue;
    const expose = manifest.od?.app?.mount?.expose;
    byName.set(manifest.name, {
      kind: "package",
      ...(product.stream && { stream: product.stream }),
      manifest: product.manifest,
      load: (requested) =>
        requested === expose
          ? product.load()
          : Promise.reject(
              new Error(`${product.packageName} exposes ${String(expose)}, not ${requested}`),
            ),
    });
  }
  return { sourceFor: (entry) => byName.get(entry.name) };
}
