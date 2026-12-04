import { createBrowserRouter, Navigate, useLocation } from "react-router";
import type { Shell } from "../shell.ts";
import { useShell } from "./context.ts";
import { Frame } from "./Frame.tsx";
import { ProductRoute } from "./ProductRoute.tsx";

/** `/` → `home`; `/<name>/*` for each enabled product; old URLs; then not found. */
export function createShellRouter(shell: Shell) {
  return createBrowserRouter([
    {
      element: <Frame />,
      children: [
        { index: true, element: <HomeRoute /> },
        ...shell.products.map((product) => ({
          path: `${product.basePath}/*`,
          element: <ProductRoute key={product.name} product={product} />,
        })),
        { path: "*", element: <FallbackRoute /> },
      ],
    },
  ]);
}

function HomeRoute() {
  const shell = useShell();
  const target = shell.redirect(useLocation()) ?? shell.home;
  if (target) return <Navigate to={target} replace />;
  return <p data-testid="empty-registry">No products are enabled in this environment.</p>;
}

function FallbackRoute() {
  const shell = useShell();
  const target = shell.redirect(useLocation());
  if (target) return <Navigate to={target} replace />;
  // B2c brings the shell's 404 page.
  return (
    <p role="status" data-testid="not-found">
      Page not found.
    </p>
  );
}
