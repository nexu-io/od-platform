import { useSyncExternalStore } from "react";
import { useShell, useShellLanguage } from "../context.ts";
import { AccessSettings } from "./AccessSettings.tsx";
import { useShellView } from "../ShellView.tsx";
import { SettingsLoading } from "./SettingsLoading.tsx";

export function AccountSettings() {
  const { session } = useShell();
  const { t } = useShellLanguage();
  const { account, loading, busy } = useSyncExternalStore(session.subscribe, session.snapshot);

  useShellView({ route: "settings", section: "account", ready: !loading });
  if (loading) return <SettingsLoading />;
  if (account.state === "unavailable") return <p role="status">{t("Account is unavailable.")}</p>;
  if (account.state !== "signed-in") {
    return (
      <div className="od-settings__card">
        <p>
          {t(
            account.state === "reauth-required"
              ? "Your session has expired. Sign in again to continue."
              : "Sign in to continue",
          )}
        </p>
        {session.canSignIn && (
          <button
            type="button"
            disabled={busy}
            onClick={() => session.requestSignIn({ hookId: "settings_signin" })}
          >
            {t(account.state === "reauth-required" ? "Sign in again" : "Sign in")}
          </button>
        )}
      </div>
    );
  }

  return (
    <>
      <div className="od-settings__card">
        <strong>{account.user?.name ?? account.user?.email}</strong>
        {account.user?.name && account.user.email && <span>{account.user.email}</span>}
        {account.workspace && (
          <p>
            {t("Workspace")} · {account.workspace.name}
          </p>
        )}
      </div>
      {account.workspace && (
        <AccessSettings
          key={JSON.stringify([account.user?.id, account.workspace.id])}
          kind="tokens"
          disabled={busy}
        />
      )}
      <AccessSettings key={account.user?.id} kind="connections" disabled={busy} />
    </>
  );
}
