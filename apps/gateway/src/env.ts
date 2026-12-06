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

export const campaignsPath: string | URL =
  process.env.OD_CAMPAIGNS_PATH ?? new URL("../../../registry/campaigns.json", import.meta.url);

export const shellDir = process.env.OD_SHELL_DIR;

/**
 * `PORT`: the port the gateway listens on, an integer from 1 to 65535 written in decimal.
 * Defaults to 8787 when unset. Any other value, an empty one included, is refused: this throws
 * with one line that says why, and `main.ts` prints it and exits before listening.
 */
export function readPort(): number {
  const value = process.env.PORT;
  if (value === undefined) return 8787;
  if (/^[1-9][0-9]{0,4}$/.test(value) && Number(value) <= 65_535) return Number(value);
  throw new Error(`PORT must be an integer from 1 to 65535, got ${JSON.stringify(value)}`);
}

export function readShutdownTimeout(): number {
  const value = process.env.OD_SHUTDOWN_TIMEOUT_MS;
  if (value === undefined) return 25_000;
  if (/^[1-9][0-9]{0,9}$/.test(value) && Number(value) <= 2_147_483_647) return Number(value);
  throw new Error(
    `OD_SHUTDOWN_TIMEOUT_MS must be an integer from 1 to 2147483647, got ${JSON.stringify(value)}`,
  );
}
