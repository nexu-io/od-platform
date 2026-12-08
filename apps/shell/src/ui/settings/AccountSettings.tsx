import { useSyncExternalStore } from "react";
import { useShell, useShellLanguage } from "../context.ts";
import { AccountCampaignOffer } from "./AccountCampaignOffer.tsx";
import { AccessSettings } from "./AccessSettings.tsx";
import { useShellView } from "../ShellView.tsx";
import { SettingsLoading } from "./SettingsLoading.tsx";

export function AccountSettings() {
  const { session, campaigns } = useShell();
  const { t } = useShellLanguage();
  const { account, billing, loading, busy } = useSyncExternalStore(
    session.subscribe,
    session.snapshot,
  );

  const offer = useSyncExternalStore(campaigns.subscribe, campaigns.snapshot)["shell.accountOffer"];

  useShellView({ route: "settings", section: "account", ready: !loading });
  if (loading) return <SettingsLoading />;
  if (account.state === "unavailable") return <p role="status">{t("Account is unavailable.")}</p>;
  if (account.state !== "signed-in") {
    if (
      account.state === "signed-out" &&
      offer?.copy["account.signedOutTitle"] &&
      offer.copy["account.signIn"] &&
      session.canSignIn
    )
      return <AccountCampaignOffer offer={offer} busy={busy} signedIn={false} />;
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
      {offer && billing.available && (billing.plan === "free" || billing.plan === "go") && (
        <AccountCampaignOffer offer={offer} busy={busy} signedIn />
      )}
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
