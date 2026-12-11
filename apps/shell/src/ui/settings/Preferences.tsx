import { useContext, useState, useSyncExternalStore } from "react";
import { STATISTICS_CONSENT_ORIGIN } from "../../../../../registry/statistics-consent.ts";
import { StatisticsConsent } from "./StatisticsConsent.tsx";
import { shellLocales } from "../../../../../registry/shell-locales.ts";
import type { ThemePreference } from "../../styles/theme.ts";
import { ThemeContext, useShell, useShellLanguage } from "../context.ts";

const themes = { system: "Follow system", light: "Light", dark: "Dark" } as const;

export function AppearanceSettings() {
  const { i18n } = useShell();
  const { locale, t } = useShellLanguage();
  const theme = useContext(ThemeContext);
  const [preference, setPreference] = useState(() => theme?.preference() ?? "dark");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  async function changeTheme(value: ThemePreference) {
    if (!theme) return;
    setSaving(true);
    setFailed(false);
    try {
      await theme.setPreference(value);
      setPreference(value);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  async function changeLocale(value: string) {
    setSaving(true);
    setFailed(false);
    try {
      const result = await i18n.setLocale({ locale: value });
      setFailed(!result.ok);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="od-settings__card">
      <div className="od-settings__field">
        <label htmlFor="od-settings-theme">{t("Theme")}</label>
        <select
          id="od-settings-theme"
          value={preference}
          disabled={saving || !theme}
          onChange={(event) => void changeTheme(event.currentTarget.value as ThemePreference)}
        >
          {Object.entries(themes).map(([value, label]) => (
            <option key={value} value={value}>
              {t(label)}
            </option>
          ))}
        </select>
      </div>
      <div className="od-settings__field">
        <label htmlFor="od-settings-language">{t("Language")}</label>
        <select
          id="od-settings-language"
          value={locale}
          disabled={saving}
          onChange={(event) => void changeLocale(event.currentTarget.value)}
        >
          {shellLocales.map(({ code, label }) => (
            <option key={code} value={code} lang={code}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {failed && <p role="alert">{t("Could not save settings")}</p>}
    </div>
  );
}

export function PrivacySettings() {
  const { session } = useShell();
  const { account, loading, busy } = useSyncExternalStore(session.subscribe, session.snapshot);
  return (
    <div className="od-settings__card">
      {window.location.origin === STATISTICS_CONSENT_ORIGIN ? (
        !loading &&
        !busy && (
          <StatisticsConsent
            key={JSON.stringify([account.state, "user" in account ? account.user?.id : undefined])}
            fallback={<LegacyPrivacyChoice />}
          />
        )
      ) : (
        <LegacyPrivacyChoice />
      )}
    </div>
  );
}

function LegacyPrivacyChoice() {
  const { tracking } = useShell();
  const { t } = useShellLanguage();
  const consent = useSyncExternalStore(tracking.subscribeConsent, tracking.consent);
  return (
    <>
      <label className="od-settings__row">
        {t("Share usage data")}
        <input
          type="checkbox"
          checked={consent}
          onChange={(event) => tracking.setConsent(event.currentTarget.checked)}
        />
      </label>
      {navigator.doNotTrack === "1" && (
        <p role="status">{t("Your browser’s Do Not Track setting blocks usage data sharing.")}</p>
      )}
    </>
  );
}
