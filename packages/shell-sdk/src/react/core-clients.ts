/**
 * The capability groups the adapters call. Internal to this entry: products get the whole SDK,
 * with the shell's capability list, from `useShellSdk()` or `connectShell()`.
 */
import type { UniversalHostBridge } from "@opendesignai/contracts";
import { createShellSdk, type ShellSdk } from "../index.ts";

/** `i18n@1`, `chrome@1` and `tracking@1`: core capabilities, whose groups always exist. */
export type CoreClients = Pick<ShellSdk, "i18n" | "chrome" | "tracking">;

/**
 * The core groups for `bridge`, before or without the shell's capability list. The SDK builds
 * them whatever the list says (a capability the shell lacks answers `UNSUPPORTED`); only
 * `available()` and `models` depend on the list. Built from no list those two would say the
 * shell offers nothing, so they are left out here and never reach a product.
 */
export function coreClients(bridge: UniversalHostBridge): CoreClients {
  const { i18n, chrome, tracking } = createShellSdk(bridge, []);
  return { i18n, chrome, tracking };
}
