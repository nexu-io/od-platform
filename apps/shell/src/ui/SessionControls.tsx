import { useSyncExternalStore } from "react";
import { useShell } from "./context.ts";

export function SessionControls() {
  const { session } = useShell();
  const { account, workspaces, loading, busy, message, hasDraft } = useSyncExternalStore(
    session.subscribe,
    session.snapshot,
  );
  if (!session.configured || loading) return null;

  return (
    <div className="od:ml-auto od:flex od:flex-wrap od:items-center od:gap-3 od:text-sm">
      {account.state === "signed-in" && (
        <>
          {account.workspace && workspaces.length > 1 && (
            <select
              aria-label="Workspace"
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
          {account.user?.name ?? account.user?.email}
          {session.canSignIn && (
            <button type="button" disabled={busy} onClick={() => void session.signOut()}>
              Sign out
            </button>
          )}
        </>
      )}
      {(account.state === "signed-out" || account.state === "reauth-required") &&
        session.canSignIn && (
          <button type="button" disabled={busy} onClick={() => session.requestSignIn()}>
            Sign in
          </button>
        )}
      {account.state === "reauth-required" && (
        <span role="status">
          {hasDraft ? "Sign in again to resume your draft." : "Please sign in again."}
        </span>
      )}
      {message && <span role="status">{message}</span>}
    </div>
  );
}
