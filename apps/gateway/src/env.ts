/**
 * Environment variables the gateway reads: name, default and meaning, in one place. The rest of
 * the gateway imports the values from here; this is the only module that reads `process.env`
 * (od/no-process-env, exemption in `.oxlintrc.json`, reason in docs/harness.md).
 */

/**
 * `OD_REGISTRY_PATH`: the product registry file. Defaults to the repository's
 * `registry/products.json`.
 */
export const registryPath: string | URL =
  process.env.OD_REGISTRY_PATH ?? new URL("../../../registry/products.json", import.meta.url);

/** `PORT`: the port the gateway listens on. Defaults to 8787. */
export const port = Number(process.env.PORT ?? 8787);
