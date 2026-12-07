export const settingsSections = {
  account: "Account",
  subscription: "Subscription & usage",
  models: "Models",
  appearance: "Appearance",
  privacy: "Privacy & data",
  mcp: "MCP",
  help: "Help",
  about: "About OpenDesign",
} as const;

export type SettingsSection = keyof typeof settingsSections;

export const motionRepository = "https://github.com/nexu-io/openmotion";
export const motionResources = {
  documentation: { label: "Documentation", href: `${motionRepository}/tree/main/docs` },
  changelog: { label: "What's new", href: `${motionRepository}/releases` },
  feedback: { label: "Feedback", href: `${motionRepository}/issues/new/choose` },
} as const;

export function resolveSettingsSection(section: unknown): SettingsSection | undefined {
  if (section === "providers" || section === "local") return "models";
  if (section === "general") return "appearance";
  if (typeof section === "string" && Object.hasOwn(settingsSections, section))
    return section as SettingsSection;
}

export function legacySettingsLocation({ search, hash }: { search: string; hash: string }) {
  const query = new URLSearchParams(search);
  if (query.get("page") !== "settings") return;
  const requested = query.get("section");
  const section = resolveSettingsSection(requested);
  if (requested && !section) return;
  query.delete("page");
  query.delete("section");
  return {
    pathname: section ? `/settings/${section}` : "/settings",
    search: query.toString(),
    hash,
  };
}
