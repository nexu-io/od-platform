import { Navigate, useLocation, useParams } from "react-router";
import { useShell, useShellLanguage } from "../context.ts";
import { ShellLink } from "../ShellLink.tsx";
import { ProductRedirect } from "../ProductRoute.tsx";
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
    if (section)
      return <Navigate to={{ pathname: `/settings/${section}`, search, hash }} replace />;
    const redirect = shell.redirect(location);
    return redirect ? <ProductRedirect to={redirect} /> : <Navigate to="/settings" replace />;
  }

  return (
    <div className="od-settings">
      <nav className="od-settings__nav" aria-label={t("Settings sections")}>
        <button
          type="button"
          className="od-settings__back"
          onClick={() => shell.navigation.back(shell.home ?? "/")}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M19 12H5m7-7-7 7 7 7" stroke="currentColor" strokeWidth="2" />
          </svg>
          {t("Go back")}
        </button>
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
