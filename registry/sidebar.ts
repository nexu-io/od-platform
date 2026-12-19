const itemNames = [
  "create",
  "explore",
  "library",
  "gameStudio",
  "motionStudio",
  "designStudio",
  "cinema",
  "shorts",
  "marketing",
  "explainer",
  "image",
  "video",
  "audio",
  "threeD",
  "mcp",
  "plugins",
] as const;

export interface SidebarSettings {
  frames: string[];
  items: Partial<Record<(typeof itemNames)[number], string>>;
  tasks?: boolean;
  appsLinks?: boolean;
}

export function readSidebar(
  value: unknown,
  isPath: (value: unknown) => value is string,
): SidebarSettings | undefined {
  if (!value || typeof value !== "object" || !("frames" in value) || !("items" in value)) return;
  const { frames, items } = value;
  if (
    !Array.isArray(frames) ||
    !frames.length ||
    !frames.every((name) => typeof name === "string" && /^[a-z][a-z0-9-]*$/u.test(name)) ||
    !items ||
    typeof items !== "object" ||
    Array.isArray(items)
  )
    return;
  const entries = Object.entries(items);
  if (
    !entries.length ||
    !entries.every(
      ([key, path]) =>
        itemNames.some((name) => name === key) && isPath(path) && !/[?#%]/u.test(path),
    )
  )
    return;
  if ("tasks" in value && typeof value.tasks !== "boolean") return;
  if ("appsLinks" in value && typeof value.appsLinks !== "boolean") return;
  return {
    ...("appsLinks" in value && { appsLinks: value.appsLinks === true }),
    frames,
    items: Object.fromEntries(entries),
    ...("tasks" in value && value.tasks === true && { tasks: true }),
  };
}
