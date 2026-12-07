export const settingsSections = {
  account: "Account",
  subscription: "Subscription & usage",
  models: "Models",
  appearance: "Appearance",
  privacy: "Privacy & data",
  mcp: "MCP",
} as const;

export type SettingsSection = keyof typeof settingsSections;

export function resolveSettingsSection(section: unknown): SettingsSection | undefined {
  if (section === "providers") return "models";
  if (typeof section === "string" && Object.hasOwn(settingsSections, section))
    return section as SettingsSection;
}
