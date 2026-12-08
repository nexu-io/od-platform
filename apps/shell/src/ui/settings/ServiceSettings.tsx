import type { ModelCatalog } from "@opendesignai/contracts";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useShell, useShellLanguage } from "../context.ts";
import { ShellView } from "../ShellView.tsx";
import { ShellLink } from "../ShellLink.tsx";
import { SettingsLoading } from "./SettingsLoading.tsx";

export function SubscriptionSettings() {
  const { billing, session, links } = useShell();
  const { locale, t } = useShellLanguage();
  const {
    account,
    billing: summary,
    loading,
  } = useSyncExternalStore(session.subscribe, session.snapshot);
  const [refreshing, setRefreshing] = useState(false);
  const [checkoutFailed, setCheckoutFailed] = useState(false);
  const balance = summary.available ? summary.balance : undefined;
  const amount = balance == null ? NaN : Number(balance);

  async function refresh() {
    setRefreshing(true);
    try {
      await billing.getSummary(true);
    } finally {
      setRefreshing(false);
    }
  }

  async function checkout(url?: string) {
    setCheckoutFailed(false);
    const result = await billing.openCheckout({
      hookId: "settings_subscription",
      ...(url && { url }),
    });
    setCheckoutFailed(!result.ok || !result.data.opened);
  }

  return (
    <div className="od-settings__card">
      <ShellView route="settings" section="subscription" ready={!loading} />
      {loading ? (
        <SettingsLoading />
      ) : summary.available ? (
        <dl>
          <dt>{t("Current plan")}</dt>
          <dd>{summary.plan}</dd>
          {Number.isFinite(amount) && (
            <>
              <dt>{t("Available balance")}</dt>
              <dd>
                {new Intl.NumberFormat(locale, { style: "currency", currency: "USD" }).format(
                  amount,
                )}
              </dd>
            </>
          )}
          {summary.quota && (
            <>
              <dt>{t("Remaining")}</dt>
              <dd>
                {new Intl.NumberFormat(locale, { style: "percent" }).format(
                  summary.quota.remainingPercent / 100,
                )}
              </dd>
            </>
          )}
        </dl>
      ) : (
        <p role="status">
          {t(
            account.state === "signed-out" || account.state === "reauth-required"
              ? "Sign in to view your plan"
              : "Billing is unavailable.",
          )}
        </p>
      )}
      <div className="od-settings__actions">
        {session.configured && account.state !== "signed-out" && (
          <button type="button" disabled={loading || refreshing} onClick={() => void refresh()}>
            {t("Refresh account")}
          </button>
        )}
        {links.pricing && (
          <button type="button" onClick={() => void checkout()}>
            {t("View plans")}
          </button>
        )}
        {links.billingConsole && (
          <button type="button" onClick={() => void checkout(links.billingConsole)}>
            {t("Manage subscription")}
          </button>
        )}
      </div>
      {checkoutFailed && <p role="alert">{t("Could not open billing.")}</p>}
    </div>
  );
}

export function ModelSettings() {
  const { models } = useShell();
  const revision = useSyncExternalStore(models.subscribe, models.revision);
  return <Catalog key={revision} />;
}

function Catalog() {
  const { models } = useShell();
  const { t } = useShellLanguage();
  const [catalog, setCatalog] = useState<ModelCatalog>();
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    void models.load(reload > 0).then((result) => {
      if (active) setCatalog(result);
    });
    return () => {
      active = false;
    };
  }, [models, reload]);

  return (
    <div className="od-settings__card">
      <ShellView route="settings" section="models" ready={Boolean(catalog)} />
      <div className="od-settings__row">
        <h2>{t("Available models")}</h2>
        {models.configured && (
          <button
            type="button"
            disabled={!catalog}
            onClick={() => {
              setCatalog(undefined);
              setReload(reload + 1);
            }}
          >
            {t("Refresh models")}
          </button>
        )}
      </div>
      {!catalog && <SettingsLoading />}
      {catalog?.status === "unavailable" && (
        <p role="status">{t("The model catalog is unavailable.")}</p>
      )}
      {catalog?.status === "empty" && <p role="status">{t("No media models available yet")}</p>}
      {catalog?.status === "auth-required" && (
        <ShellLink to="/settings/account">{t("Sign in to continue")}</ShellLink>
      )}
      {catalog?.status === "ready" && (
        <ul className="od-settings__list">
          {catalog.models.map((model) => (
            <li key={model.id} className="od-settings__row">
              <div>
                <strong>{model.label}</strong>
                <div className="od-settings__muted">
                  {model.provider} · {model.kind}
                </div>
              </div>
              <span>
                {t(
                  !model.enabled
                    ? "Disabled"
                    : catalog.defaults[model.kind] === model.id
                      ? "Default"
                      : "Enabled",
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
