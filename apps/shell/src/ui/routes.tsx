import { isProductRoute } from "@opendesignai/contracts";
import { motionExit } from "../routing/motion.ts";
import { lazy, Suspense, useEffect } from "react";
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

/** Product routes are case-sensitive and match the full registered basename, not decoded segments. */
export function createShellRouter(shell: Shell, registryAvailable = true) {
  return createBrowserRouter(shellRoutes(shell, registryAvailable));
}

export function shellRoutes(
  shell: Pick<Shell, "products" | "mount">,
  registryAvailable: boolean,
): RouteObject[] {
  const errorElement = <RouteError />;
  if (shell.mount) {
    const product = shell.products.find(({ basePath }) => basePath === shell.mount?.mountBase);
    return [
      {
        element: <Frame />,
        errorElement,
        children: [
          {
            path: shell.mount.mountBase + "/*",
            caseSensitive: true,
            element: product ? (
              <ExactProductRoute product={product} />
            ) : registryAvailable ? (
              <NotFound />
            ) : (
              <RegistryUnavailable />
            ),
            errorElement,
          },
        ],
      },
    ];
  }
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

// React Router decodes segments before matching; the product router sees the raw basename.
function ExactProductRoute({ product }: { product: ShellProduct }) {
  const shell = useShell();
  const location = useLocation();
  if (!isProductRoute(product.name, location.pathname)) return <NotFound />;
  const href = location.pathname + location.search + location.hash;
  if (shell.mount && motionExit(shell.mount, href, href)) return <ExitAlias href={href} />;
  const target = shell.redirect(location, { productRoute: true });
  if (target) return <ProductRedirect to={target} />;
  return <ProductRoute product={product} />;
}

function ExitAlias({ href }: { href: string }) {
  const { navigation } = useShell();
  useEffect(() => navigation.navigate(href, { replace: true }), [navigation, href]);
  return null;
}

function FallbackRoute() {
  const shell = useShell();
  const target = shell.redirect(useLocation());
  if (target) return <ProductRedirect to={target} />;
  return <NotFound />;
}
