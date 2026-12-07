import { Navigate, useLocation, useParams } from "react-router";
import { useShell, useShellLanguage } from "../context.ts";
import { ShellLink } from "../ShellLink.tsx";
import { AccountSettings } from "./AccountSettings.tsx";
import { AppearanceSettings, PrivacySettings } from "./Preferences.tsx";
import { ModelSettings, SubscriptionSettings } from "./ServiceSettings.tsx";
import { resolveSettingsSection, settingsSections } from "./sections.ts";

const panels = {
  account: <AccountSettings />,
  subscription: <SubscriptionSettings />,
  models: <ModelSettings />,
  appearance: <AppearanceSettings />,
  privacy: <PrivacySettings />,
  mcp: <McpSettings />,
  help: <Resources />,
  about: <Resources about />,
};

export function SettingsPage() {
  const { section: requested } = useParams();
  const location = useLocation();
  const { search, hash } = location;
  const shell = useShell();
  const section = resolveSettingsSection(requested);
  const { t } = useShellLanguage();
  if (requested !== section) {
    const target = section
      ? { pathname: `/settings/${section}`, search, hash }
      : (shell.redirect(location) ?? "/settings");
    return <Navigate to={target} replace />;
  }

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
        {section && panels[section]}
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

const motionRepository = "https://github.com/nexu-io/openmotion";
const resources = [
  { label: "Documentation", href: `${motionRepository}/tree/main/docs` },
  { label: "What's new", href: `${motionRepository}/releases` },
  { label: "Feedback", href: `${motionRepository}/issues/new/choose` },
];

function Resources({ about = false }: { about?: boolean }) {
  const { t } = useShellLanguage();
  return (
    <div className="od-settings__card">
      {about && (
        <a href={motionRepository} target="_blank" rel="noreferrer">
          {t("View source code")}
        </a>
      )}
      {resources.map(({ label, href }) => (
        <a key={href} href={href} target="_blank" rel="noreferrer">
          {t(label)}
        </a>
      ))}
      <McpSettings />
    </div>
  );
}
