import { Navigate, useParams } from "react-router";
import { useShell, useShellLanguage } from "../context.ts";
import { ShellLink } from "../ShellLink.tsx";
import { AccountSettings } from "./AccountSettings.tsx";
import { AppearanceSettings, PrivacySettings } from "./Preferences.tsx";
import { ModelSettings, SubscriptionSettings } from "./ServiceSettings.tsx";
import { isSettingsSection, settingsSections } from "./sections.ts";

const panels = {
  account: AccountSettings,
  subscription: SubscriptionSettings,
  models: ModelSettings,
  appearance: AppearanceSettings,
  privacy: PrivacySettings,
  mcp: McpSettings,
};

export function SettingsPage() {
  const { section } = useParams();
  const { t } = useShellLanguage();
  if (section !== undefined && !isSettingsSection(section))
    return <Navigate to="/settings" replace />;

  const Panel = section && panels[section];
  return (
    <div className="od-settings">
      <nav className="od-settings__nav" aria-label={t("Settings sections")}>
        {Object.entries(settingsSections).map(([id, title]) => (
          <ShellLink key={id} to={`/settings/${id}`} current={id === section}>
            {t(title)}
          </ShellLink>
        ))}
      </nav>
      <div className="od-settings__body">
        <h1>{t(section ? settingsSections[section] : "Settings")}</h1>
        {Panel && <Panel />}
      </div>
    </div>
  );
}

function McpSettings() {
  const { links } = useShell();
  const { t } = useShellLanguage();
  const setup = links.mcpSetup;
  if (!setup) return <p role="status">{t("MCP setup is unavailable.")}</p>;
  const label = t("Set up connection");
  return setup.startsWith("/") ? (
    <ShellLink to={setup}>{label}</ShellLink>
  ) : (
    <a href={setup}>{label}</a>
  );
}
