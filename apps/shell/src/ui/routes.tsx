import { isProductRoute } from "@opendesignai/contracts";
import { lazy, Suspense } from "react";
import {
  createBrowserRouter,
  Navigate,
  useLocation,
  useParams,
  type RouteObject,
} from "react-router";
import { SETTINGS_PATH } from "../../../../registry/shell-routes.ts";
import type { ShellProduct } from "../products/catalog.ts";
import type { Shell } from "../shell.ts";
import { useShell, useShellLanguage } from "./context.ts";
import { ShellView } from "./ShellView.tsx";
import { Frame } from "./Frame.tsx";
import { ProductRedirect, ProductRoute } from "./ProductRoute.tsx";
import { NotFound, RegistryUnavailable, RouteError } from "./RouteNotice.tsx";
import { legacySettingsLocation, resolveSettingsSection } from "../../../../registry/sections.ts";
import { SettingsLoading } from "./settings/SettingsLoading.tsx";

const SettingsPage = lazy(async () => ({
  default: (await import("./settings/SettingsPage.tsx")).SettingsPage,
}));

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

export function shellRoutes(
  shell: Pick<Shell, "products">,
  registryAvailable: boolean,
): RouteObject[] {
  const errorElement = <RouteError />;
  return [
    {
      element: <Frame />,
      errorElement,
      children: [
        { index: true, element: <HomeRoute registryAvailable={registryAvailable} />, errorElement },
        {
          path: `${SETTINGS_PATH}/:section?`,
          element: <SettingsRoute />,
          errorElement,
        },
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

function SettingsRoute() {
  const { section: requested } = useParams();
  const location = useLocation();
  const { search, hash } = location;
  const shell = useShell();
  const section = resolveSettingsSection(requested);
  if (requested !== section) {
    if (section)
      return <Navigate to={{ pathname: `/settings/${section}`, search, hash }} replace />;
    const redirect = shell.redirect(location);
    return redirect ? <ProductRedirect to={redirect} /> : <Navigate to="/settings" replace />;
  }
  return (
    <Suspense fallback={<SettingsLoading />}>
      <SettingsPage section={section} />
    </Suspense>
  );
}

function HomeRoute({ registryAvailable }: { registryAvailable: boolean }) {
  const shell = useShell();
  const location = useLocation();
  const { t } = useShellLanguage();
  const settings = legacySettingsLocation(location);
  if (settings) return <Navigate to={settings} replace />;
  const target = shell.redirect(location) ?? shell.home;
  if (target) return <ProductRedirect to={target} />;
  if (!registryAvailable) return <RegistryUnavailable />;
  return (
    <p data-testid="empty-registry">
      <ShellView route="home" />
      {t("No products are enabled in this environment.")}
    </p>
  );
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
  if (!isProductRoute(product.name, location.pathname)) return <NotFound />;
  const target = shell.redirect(location, { productRoute: true });
  if (target) return <ProductRedirect to={target} />;
  return <ProductRoute product={product} />;
}

function FallbackRoute() {
  const shell = useShell();
  const target = shell.redirect(useLocation());
  if (target) return <ProductRedirect to={target} />;
  return <NotFound />;
}
