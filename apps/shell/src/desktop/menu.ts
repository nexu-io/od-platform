import type { ShellNavigation } from "../routing/navigation.ts";
import type { DesktopHost } from "./host.ts";

const paths = new Map([
  ["open-settings", "/settings"],
  ["open-about", "/settings/about"],
  ["open-help", "/settings/help"],
  ["open-mcp-connect", "/settings/mcp"],
]);

export function connectDesktopMenu(host: DesktopHost, navigation: ShellNavigation) {
  return host.subscribe("window", "menuAction", (action) => {
    if (typeof action !== "string") return;
    const path = paths.get(action);
    if (path) navigation.navigate(path);
  });
}
