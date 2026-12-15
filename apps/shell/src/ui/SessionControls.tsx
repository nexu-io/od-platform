import { useId, useState, useSyncExternalStore } from "react";
import { sessionUnavailableMessage } from "../session/session.ts";
import { useShell, useShellLanguage } from "./context.ts";
import { MotionHeaderIcon } from "./motion-header-icons.tsx";

export function SessionControls({ motion = false }: { motion?: boolean }) {
  const { session, mount } = useShell();
  const { t } = useShellLanguage();
  const { account, workspaces, loading, busy, message, hasDraft } = useSyncExternalStore(
    session.subscribe,
    session.snapshot,
  );
  const [retrying, setRetrying] = useState(false);
  const status = useId();
  if (!session.configured || loading) return null;
  const statusMessage = message && t(message);
  const unavailable = account.state === "unavailable";
  const unavailableMessage = t(sessionUnavailableMessage);
  const unavailableStatus = statusMessage
    ? `${unavailableMessage} ${statusMessage}`
    : unavailableMessage;
  const retry = async () => {
    setRetrying(true);
    try {
      await session.getAccount();
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div className="od-session-controls">
      {account.state === "signed-in" && (
        <>
          {!mount && account.workspace && workspaces.length > 1 && (
            <select
              aria-label={t("Workspace")}
              value={account.workspace.id}
              disabled={busy}
              onChange={(event) => void session.switchWorkspace(event.currentTarget.value)}
            >
              {workspaces.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          )}
          {account.user && (
            <span className="od-account-name" title={account.user.name ?? account.user.email}>
              {account.user.name ?? account.user.email}
            </span>
          )}
          {session.canSignIn && (
            <button
              type="button"
              data-menu-row={motion || undefined}
              disabled={busy}
              onClick={() => void session.signOut()}
            >
              {motion && <MotionHeaderIcon icon="signIn" className="od-motion-signout-icon" />}
              {t("Sign out")}
            </button>
          )}
        </>
      )}
      {(account.state === "signed-out" || account.state === "reauth-required" || unavailable) &&
        session.canSignIn && (
          <button
            type="button"
            data-menu-row={motion || undefined}
            disabled={busy}
            onClick={() => session.requestSignIn()}
          >
            {motion && <MotionHeaderIcon icon="signIn" />}
            {t(motion ? "Sign in with OpenDesign" : "Sign in")}
          </button>
        )}
      {account.state === "reauth-required" && (
        <span role="status">
          {t(
            hasDraft
              ? "Your session has expired. Your unsaved draft is preserved — sign in again to continue."
              : "Your session has expired. Sign in again to continue.",
          )}
        </span>
      )}
      {unavailable && (
        <>
          <span id={status} role="status" data-od-status="degraded" title={unavailableStatus}>
            {unavailableStatus}
          </span>
          <button
            type="button"
            title={unavailableMessage}
            aria-describedby={status}
            data-menu-row={motion || undefined}
            disabled={busy || retrying}
            onClick={() => void retry()}
          >
            {t("Retry")}
          </button>
        </>
      )}
      {statusMessage && !unavailable && (
        <span role="status" title={statusMessage}>
          {statusMessage}
        </span>
      )}
    </div>
  );
}
