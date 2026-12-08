import { isPrPreviewHost } from "../../../../registry/pr-preview.ts";

export function assertDesktopPreviewAllowed(browser: Window): void {
  if (
    isPrPreviewHost(new URL(browser.location.href)) &&
    Reflect.has(browser, "__OPENMOTION_HOST__")
  )
    throw new Error("PR preview is unavailable in the desktop shell");
}
