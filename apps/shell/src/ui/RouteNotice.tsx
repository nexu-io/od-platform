import { useRouteError, isRouteErrorResponse } from "react-router";
import { useShellLanguage } from "./context.ts";
import { ShellLink } from "./ShellLink.tsx";

export function NotFound() {
  const { t } = useShellLanguage();
  return (
    <section className="od-route-notice" data-testid="not-found">
      <h1>{t("Page not found")}</h1>
      <p>Check the address or return to OpenDesign.</p>
      <ShellLink to="/">Back to OpenDesign</ShellLink>
    </section>
  );
}

export function RegistryUnavailable() {
  const { t } = useShellLanguage();
  return (
    <section className="od-route-notice" role="alert" data-testid="registry-unavailable">
      <h1>{t("Product configuration could not be loaded")}</h1>
      <button type="button" onClick={() => window.location.reload()}>
        {t("Refresh")}
      </button>
    </section>
  );
}

export function RouteError() {
  const error = useRouteError();
  if (isRouteErrorResponse(error) && error.status === 404) return <NotFound />;
  return (
    <section className="od-route-notice" role="alert" data-testid="route-error">
      <h1>This page could not be opened</h1>
      <ShellLink to="/">Back to OpenDesign</ShellLink>
    </section>
  );
}
