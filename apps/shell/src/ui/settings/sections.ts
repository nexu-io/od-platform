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

export function resolveSettingsSection(section: unknown): SettingsSection | undefined {
  if (section === "providers" || section === "local") return "models";
  if (section === "general") return "appearance";
  if (typeof section === "string" && Object.hasOwn(settingsSections, section))
    return section as SettingsSection;
}
