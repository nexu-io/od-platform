/**
 * Environment variables the shell's Vite config reads (Node side: dev server and build): name,
 * default and meaning, in one place. Browser code reads none. This is the only shell module that
 * reads `process.env` (od/no-process-env, exemption in `.oxlintrc.json`, reason in
 * docs/harness.md).
 */

/**
 * `OD_GATEWAY_URL`: the gateway the dev server and `vite preview` proxy to. Defaults to a local
 * gateway.
 */
export const gatewayUrl = process.env.OD_GATEWAY_URL ?? "http://localhost:8787";

/**
 * `OD_COMPOSE`: the composition file naming the product packages built into the shell (B4, see
 * `vite/compose.ts`). Unset, the shell builds and starts with no product.
 */
export const compositionFile = process.env.OD_COMPOSE;

export const compositionSsr = process.env.OD_COMPOSE_SSR === "1";
