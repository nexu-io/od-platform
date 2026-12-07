import { useContext } from "react";
import { createBrowserRouter, Navigate, type NavigateProps, useLocation } from "react-router";
import { SETTINGS_PATH } from "../../../../registry/shell-routes.ts";
import type { ShellProduct } from "../products/catalog.ts";
import type { Shell } from "../shell.ts";
import { DocumentContext, useShell, useShellLanguage } from "./context.ts";
import { Frame } from "./Frame.tsx";
import { ProductStream } from "../ssr/ProductStream.tsx";
import { NotFound, RegistryUnavailable, RouteError } from "./RouteNotice.tsx";
import { resolveSettingsSection } from "./settings/sections.ts";
import { SettingsPage } from "./settings/SettingsPage.tsx";

/**
 * `/` → `home`; `/<name>/*` for each enabled product; old URLs; then not found.
 *
 * A URL belongs to a product only when its first path segment, as written, is the product's
 * name: that is how the shell tells which product a URL belongs to (`navigation.ts`), and how the
 * product's router strips its basename. Product routes are case-sensitive, so `/ALPHA/editor`
 * does not match; `ExactProductRoute` catches percent-encoded names. Such URLs are not found;
 * they are not rewritten (B2 decision).
 */
export function createShellRouter(shell: Shell, registryAvailable = true) {
  return createBrowserRouter(shellRoutes(shell, registryAvailable));
}

export function shellRoutes(shell: Shell, registryAvailable: boolean) {
  const errorElement = <RouteError />;
  return [
    {
      element: <Frame />,
      errorElement,
      children: [
        { index: true, element: <HomeRoute registryAvailable={registryAvailable} />, errorElement },
        { path: `${SETTINGS_PATH}/:section?`, element: <SettingsRoute />, errorElement },
        ...shell.products.map((product) => ({
          path: `${product.basePath}/*`,
          caseSensitive: true,
          element: <ExactProductRoute key={product.name} product={product} />,
          errorElement,
        })),
        {
          path: "*",
          element: registryAvailable ? <FallbackRoute /> : <RegistryUnavailable />,
          errorElement,
        },
      ],
    },
  ];
}

function ClientRedirect(props: NavigateProps) {
  return useContext(DocumentContext) === "initial" ? null : <Navigate {...props} />;
}

function SettingsRoute() {
  return useContext(DocumentContext) === "initial" ? null : <SettingsPage />;
}

function HomeRoute({ registryAvailable }: { registryAvailable: boolean }) {
  const shell = useShell();
  const location = useLocation();
  const { t } = useShellLanguage();
  const query = new URLSearchParams(location.search);
  const requested = query.get("section");
  const section = resolveSettingsSection(requested);
  if (query.get("page") === "settings" && (!requested || section)) {
    query.delete("page");
    query.delete("section");
    const pathname = section ? `/settings/${section}` : "/settings";
    return (
      <ClientRedirect to={{ pathname, search: query.toString(), hash: location.hash }} replace />
    );
  }
  const target = shell.redirect(location) ?? shell.home;
  if (target) return <ClientRedirect to={target} replace />;
  if (!registryAvailable) return <RegistryUnavailable />;
  return <p data-testid="empty-registry">{t("No products are enabled in this environment.")}</p>;
}

/**
 * react-router decodes each segment before it matches routes, so `/%61lpha/editor` matches
 * alpha's route; the shell and alpha's router read the raw path and see no alpha there, so the
 * product would see a URL outside its base path and leaving it would skip the leave flow. Only
 * the exact name renders the product's route, and nothing of the product loads otherwise.
 */
function ExactProductRoute({ product }: { product: ShellProduct }) {
  const shell = useShell();
  const location = useLocation();
  const segment = location.pathname.split("/")[1];
  if (segment !== product.name) return <NotFound />;
  const target = shell.redirect(location, { productRoute: true });
  if (target) return <ClientRedirect to={target} replace />;
  return <ProductStream product={product} />;
}

function FallbackRoute() {
  const shell = useShell();
  const target = shell.redirect(useLocation());
  if (target) return <ClientRedirect to={target} replace />;
  return <NotFound />;
}
