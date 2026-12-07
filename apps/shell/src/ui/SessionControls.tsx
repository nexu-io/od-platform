import { useSyncExternalStore } from "react";
import { useShell, useShellLanguage } from "./context.ts";

export function SessionControls() {
  const { session } = useShell();
  const { t } = useShellLanguage();
  const { account, workspaces, loading, busy, message, hasDraft } = useSyncExternalStore(
    session.subscribe,
    session.snapshot,
  );
  if (!session.configured || loading) return null;
  const statusMessage = message && t(message);

  return (
    <div className="od-session-controls od:ml-auto od:flex od:flex-wrap od:items-center od:gap-3 od:text-sm">
      {account.state === "signed-in" && (
        <>
          {account.workspace && workspaces.length > 1 && (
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
            <button type="button" disabled={busy} onClick={() => void session.signOut()}>
              {t("Sign out")}
            </button>
          )}
        </>
      )}
      {(account.state === "signed-out" || account.state === "reauth-required") &&
        session.canSignIn && (
          <button type="button" disabled={busy} onClick={() => session.requestSignIn()}>
            {t("Sign in")}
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
      {statusMessage && (
        <span role="status" title={statusMessage}>
          {statusMessage}
        </span>
      )}
    </div>
  );
}
