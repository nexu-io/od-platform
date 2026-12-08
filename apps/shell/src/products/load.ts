import type { ProductModule } from "@opendesignai/contracts";
import { markStartup } from "../startup-timing.ts";
import type { ShellProduct } from "./catalog.ts";

export type ProductLoad =
  | { status: "ready"; module: ProductModule }
  | {
      status: "failed";
      reason: "unavailable" | "refused" | "import" | "invalid-module";
      detail: string;
    };

/**
 * Loads a product's mount module, at most once per product and page. Never rejects: every
 * failure is a result the product's route shows as a notice.
 */
export function loadProductModule(
  product: ShellProduct,
  cache = moduleCache,
): Promise<ProductLoad> {
  const key = product.source?.version ? `${product.name}@${product.source.version}` : product.name;
  const cached = cache.get(key);
  if (cached) return cached;
  const pending = load(product);
  cache.set(key, pending);
  // A failed import may succeed later (a deploy in progress); do not keep the failure.
  void pending.then((result) => {
    if (result.status === "failed" && result.reason === "import") cache.delete(key);
  });
  return pending;
}

const moduleCache = new Map<string, Promise<ProductLoad>>();

async function load(product: ShellProduct): Promise<ProductLoad> {
  const { source, negotiation, manifest } = product;
  if (!source) {
    return {
      status: "failed",
      reason: "unavailable",
      detail: "This product is not part of this build of the shell.",
    };
  }
  if (!negotiation?.load || !manifest?.od.app) {
    return { status: "failed", reason: "refused", detail: describeRefusal(product) };
  }
  let module: unknown;
  markStartup("product-import-start");
  try {
    module = await source.load(manifest.od.app.mount.expose);
  } catch (error) {
    return {
      status: "failed",
      reason: "import",
      detail: error instanceof Error ? error.message : String(error),
    };
  } finally {
    markStartup("product-import-end");
  }
  if (typeof (module as { mount?: unknown } | null)?.mount !== "function") {
    return {
      status: "failed",
      reason: "invalid-module",
      detail: `${manifest.od.app.mount.expose} does not export mount()`,
    };
  }
  return { status: "ready", module: module as ProductModule };
}

function describeRefusal({ negotiation, manifest, name }: ShellProduct): string {
  if (!negotiation) return `${name} has no manifest.`;
  switch (negotiation.outcome) {
    case "missing-required-capabilities":
      return `This shell does not offer ${negotiation.missingRequired.join(", ")}.`;
    case "unsupported-mount-version":
      return `This shell cannot mount entry version ${negotiation.unsupportedMountVersion ?? "?"}.`;
    case "unsupported-spec-version":
      return "The manifest needs a newer shell.";
    case "invalid-manifest":
      return `The manifest is invalid: ${negotiation.problems.map((p) => `${p.path || "(root)"} ${p.message}`).join("; ")}`;
    case "load":
      return manifest
        ? `${name} is not named ${name} in its manifest.`
        : `${name} has no manifest.`;
  }
}
