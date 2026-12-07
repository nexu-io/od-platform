import { useContext, useId, useState } from "react";
import { shellLocales } from "../../../../registry/shell-locales.ts";
import { ThemeContext, useShell, useShellLanguage } from "./context.ts";
import { MotionHeaderIcon } from "./motion-header-icons.tsx";

const themes = { light: "Light", dark: "Dark", system: "Follow system" } as const;

export function MotionAccountPreferences({ onDone }: { onDone: () => void }) {
  const { i18n } = useShell();
  const { locale, t } = useShellLanguage();
  const theme = useContext(ThemeContext);
  const [failure, setFailure] = useState(false);
  const appearance = useId();
  const language = useId();
  const currentTheme = theme?.preference();

  async function applyTheme(value: keyof typeof themes) {
    if (!theme) return;
    try {
      await theme.setPreference(value);
      setFailure(false);
      onDone();
    } catch {
      setFailure(true);
    }
  }

  async function applyLanguage(value: string) {
    const result = await i18n.setLocale({ locale: value });
    setFailure(!result.ok);
    if (result.ok) onDone();
  }

  return (
    <>
      {currentTheme && (
        <>
          <button
            type="button"
            data-menu-row
            aria-haspopup="dialog"
            aria-controls={appearance}
            popoverTarget={appearance}
          >
            <span className="om-menu-label">
              <MotionHeaderIcon icon="appearance" />
              {t("Appearance")}
            </span>
            <span className="om-menu-detail">
              {t(themes[currentTheme])}
              <MotionHeaderIcon icon="submenu" size={14} />
            </span>
          </button>
          <div
            id={appearance}
            popover="auto"
            role="dialog"
            data-menu-panel
            className="od-motion-account-submenu"
            aria-label={t("Appearance")}
          >
            {Object.entries(themes).map(([value, label]) => (
              <button
                type="button"
                key={value}
                data-menu-row
                aria-pressed={value === currentTheme}
                onClick={() => void applyTheme(value as keyof typeof themes)}
              >
                {t(label)}
              </button>
            ))}
          </div>
        </>
      )}
      <button
        type="button"
        data-menu-row
        aria-haspopup="dialog"
        aria-controls={language}
        popoverTarget={language}
      >
        <span className="om-menu-label">
          <MotionHeaderIcon icon="language" />
          {t("Language")}
        </span>
        <span className="om-menu-detail">
          {shellLocales.find(({ code }) => code === locale)?.label}
          <MotionHeaderIcon icon="submenu" size={14} />
        </span>
      </button>
      <div
        id={language}
        popover="auto"
        role="dialog"
        data-menu-panel
        className="od-motion-account-submenu"
        aria-label={t("Language")}
      >
        {shellLocales.map(({ code, label }) => (
          <button
            type="button"
            key={code}
            lang={code}
            data-menu-row
            aria-pressed={code === locale}
            onClick={() => void applyLanguage(code)}
          >
            {label}
          </button>
        ))}
      </div>
      {failure && <p role="status">{t("Could not save settings")}</p>}
    </>
  );
}
