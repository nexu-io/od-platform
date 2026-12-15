import { isProductRoute } from "@opendesignai/contracts";
import { motionExit } from "../routing/motion.ts";
import { matchRoutes } from "react-router";
import { SETTINGS_PATH } from "../../../../registry/shell-routes.ts";
import { isLoadable } from "../products/catalog.ts";
import { loadProductModule } from "../products/load.ts";
import type { Shell } from "../shell.ts";
import { shellRoutes } from "./routes.tsx";
import { legacySettingsLocation, resolveSettingsSection } from "../../../../registry/sections.ts";

type StartupShell = Pick<Shell, "home" | "products" | "redirect" | "mount">;
type StartupLocation = Pick<Location, "pathname" | "search" | "hash">;

export function preloadStartupProduct(shell: StartupShell, location: StartupLocation) {
  if (shell.mount && motionExit(shell.mount, location.pathname, location.pathname)) return;
  const routes = shellRoutes(shell, true);
  let current = location;
  const visited = new Set<string>();
  while (!visited.has(current.pathname)) {
    visited.add(current.pathname);
    const match = matchRoutes(routes, current)?.at(-1);
    if (!match) return;
    const { route, params } = match;
    if (route.index && legacySettingsLocation(current)) return;
    if (
      route.path === `${SETTINGS_PATH}/:section?` &&
      (!params.section || resolveSettingsSection(params.section))
    )
      return;
    const product = shell.products.find((candidate) => route.path === `${candidate.basePath}/*`);
    if (product && !isProductRoute(product.name, current.pathname)) return;
    const target =
      shell.redirect(current, { productRoute: Boolean(product) }) ??
      (route.index ? shell.home : null);
    if (!target) {
      if (product && isLoadable(product) && product.source?.kind !== "dev") {
        void loadProductModule(product);
      }
      return;
    }
    current = new URL(target, "https://shell.invalid");
  }
}
