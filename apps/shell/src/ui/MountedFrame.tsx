import { GAME_PRODUCT } from "../../../../registry/game-routing.ts";
import { gameGuest } from "../session/ogsd.ts";
import { useEffect, useSyncExternalStore } from "react";
import { motionExit, motionGuestPage } from "../routing/motion.ts";
import { authorizationReturn } from "../session/mounted-session.ts";
import { sessionUnavailableMessage } from "../session/session.ts";
import { useShell, useShellLanguage } from "./context.ts";
import { Frame } from "./Frame.tsx";
import { ShellLink } from "./ShellLink.tsx";

export function MountedFrame() {
  const { session, mount, navigation, studio, history } = useShell();
  const { pair, loading, busy, account, message } = useSyncExternalStore(
    session.subscribe,
    session.snapshot,
  );
  const { t } = useShellLanguage();
  const href = useSyncExternalStore(history.subscribe, history.href);
  const current = new URL(href, location.origin);
  const alias = mount && motionExit(mount, href, href);
  const ready = !loading && (mount ? pair === "matched" : !pair) && account.state === "signed-in";
  const authorize = ready && mount && authorizationReturn(mount, current.search);
  useEffect(() => {
    if (alias) navigation.navigate(href, { replace: true });
    else if (authorize) location.replace(authorize);
  }, [alias, authorize, href, navigation]);
  if (alias || authorize || loading)
    return (
      <div className="od-frame od-route-notice od:content-center" role="status" aria-busy="true">
        {t("Loading…")}
      </div>
    );
  if (ready || (studio === GAME_PRODUCT && !mount && gameGuest(account, pair)))
    return <Frame key={JSON.stringify([account.user?.id, account.workspace?.id])} />;
  if (
    mount &&
    pair === (mount.studio ? "motion_signed_out" : "game_signed_out") &&
    account.state === "signed-out" &&
    motionGuestPage(current, Boolean(mount.studio))
  )
    return <Frame key="guest" />;
  if (pair === "previous_account_project" && mount)
    return (
      <main className="od-frame od-route-notice od:content-center">
        <p role="status">{t("This project is not in your current account.")}</p>
        <a className="od:underline" href={mount.mountBase}>
          {t("Project list")}
        </a>
      </main>
    );
  const workspace = pair === "workspace_mismatch";
  const mismatch = workspace || pair === "account_mismatch" || pair === "choose_account";
  const pending = pair === "logout_pending" || pair === "game_logout_pending";
  const projectError = pair === "project_unavailable";
  const unavailable =
    (!pair && (!!mount || account.state === "unavailable")) ||
    pair === "unavailable" ||
    projectError;
  return (
    <main className="od-frame od-route-notice od:content-center">
      <p role="status">
        {t(
          pending
            ? "Sign-out is not confirmed. Retry signing out."
            : unavailable
              ? projectError
                ? "Could not open project"
                : sessionUnavailableMessage
              : mismatch
                ? "Your account or workspace differs from the host account."
                : "Sign in to continue",
        )}
      </p>
      {message && <p role="alert">{t(message)}</p>}
      <div className="od:flex od:flex-wrap od:justify-center od:items-center od:gap-4 od:[&>button]:cursor-pointer od:[&>button]:rounded-lg od:[&>button]:border od:[&>button]:px-4 od:[&>button]:py-2">
        {(unavailable || pair === "retry") && (
          <button disabled={busy} onClick={() => void session.getAccount(true)}>
            {t("Retry")}
          </button>
        )}
        {workspace && (
          <button disabled={busy} onClick={() => void session.align(true)}>
            {t("Switch to the host workspace")}
          </button>
        )}
        {(pair === "account_mismatch" || workspace) && (
          <button disabled={busy} onClick={() => void session.align(false)}>
            {t("Switch to the host account")}
          </button>
        )}
        {!pending && !unavailable && (!mismatch || pair === "choose_account") && (
          <button disabled={busy} onClick={() => session.requestSignIn()}>
            {t(
              pair === "continue" || pair === "retry" || pair === "motion_signed_out"
                ? "Continue signing in to Motion"
                : "Sign in",
            )}
          </button>
        )}
        {pair === "choose_account" && (
          <button disabled={busy} onClick={() => void session.switchHost()}>
            {t("Switch accounts on the host")}
          </button>
        )}
        {(mismatch || pending || projectError) && (
          <ShellLink to="/">{t("Return to the host")}</ShellLink>
        )}
        {(mismatch || pair === "logout_pending") && (
          <button disabled={busy} onClick={() => void session.signOut()}>
            {t("Sign out")}
          </button>
        )}
      </div>
    </main>
  );
}
