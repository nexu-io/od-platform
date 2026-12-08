import { useRouteError, isRouteErrorResponse } from "react-router";
import { useShell, useShellLanguage } from "./context.ts";
import { ShellView } from "./ShellView.tsx";
import { ShellLink } from "./ShellLink.tsx";

export function NotFound() {
  const { t } = useShellLanguage();
  const { home } = useShell();
  const explore = home?.endsWith("/explore");
  return (
    <section className="od-not-found" data-testid="not-found" aria-labelledby="od-not-found-title">
      <ShellView route="not-found" />
      <span className="od-not-found__code" aria-hidden="true">
        404
      </span>
      <h1 id="od-not-found-title">{t("Page not found")}</h1>
      <p>{t("The page you are looking for does not exist or is no longer available.")}</p>
      <ShellLink to="/">
        {t(explore ? "Back to Explore" : "Back to OpenDesign")}
        <span aria-hidden="true">→</span>
      </ShellLink>
    </section>
  );
}

export function RegistryUnavailable() {
  const { t } = useShellLanguage();
  return (
    <section className="od-route-notice" role="alert" data-testid="registry-unavailable">
      <ShellView route="registry-unavailable" />
      <h1>{t("Product configuration could not be loaded")}</h1>
      <button type="button" onClick={() => window.location.reload()}>
        {t("Refresh")}
      </button>
    </section>
  );
}

export function RouteError() {
  const error = useRouteError();
  const { t } = useShellLanguage();
  if (isRouteErrorResponse(error) && error.status === 404) return <NotFound />;
  return (
    <section className="od-route-notice" role="alert" data-testid="route-error">
      <ShellView route="error" />
      <h1>{t("This page could not be opened")}</h1>
      <ShellLink to="/">{t("Back to OpenDesign")}</ShellLink>
    </section>
  );
}
