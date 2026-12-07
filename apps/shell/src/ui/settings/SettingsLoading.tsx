import { useShellLanguage } from "../context.ts";

export function SettingsLoading() {
  const { t } = useShellLanguage();
  return (
    <div className="od-settings-loading" role="status" aria-label={t("Loading…")}>
      <span aria-hidden="true" />
      <span aria-hidden="true" />
      <span aria-hidden="true" />
    </div>
  );
}
