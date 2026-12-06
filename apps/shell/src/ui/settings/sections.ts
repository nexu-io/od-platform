export const settingsSections = {
  account: "Account",
  subscription: "Subscription & usage",
  models: "Models",
  appearance: "Appearance",
  privacy: "Privacy & data",
  mcp: "MCP",
} as const;

export type SettingsSection = keyof typeof settingsSections;

export function isSettingsSection(section: unknown): section is SettingsSection {
  return typeof section === "string" && Object.hasOwn(settingsSections, section);
}
