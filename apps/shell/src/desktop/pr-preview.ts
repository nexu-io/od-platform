import { isPrPreviewHost } from "../../../../registry/pr-preview.ts";
import { hasDesktopRuntime } from "./runtime-global.ts";

export function assertDesktopPreviewAllowed(browser: Window): void {
  if (isPrPreviewHost(new URL(browser.location.href)) && hasDesktopRuntime(browser))
    throw new Error("PR preview is unavailable in the desktop shell");
}
