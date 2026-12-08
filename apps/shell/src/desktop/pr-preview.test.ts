import { expect, it, vi } from "vitest";
import { PR_PREVIEW_HOST } from "../../../../registry/pr-preview.ts";
import { assertDesktopPreviewAllowed } from "./pr-preview.ts";

it("blocks desktop shell startup on the PR preview host before reading the native bridge", () => {
  const readBridge = vi.fn<() => unknown>();
  const browser = {
    location: { href: `https://${PR_PREVIEW_HOST}/` },
    get __OPENMOTION_HOST__() {
      return readBridge();
    },
  };
  expect(() => assertDesktopPreviewAllowed(browser as unknown as Window)).toThrow(
    "PR preview is unavailable in the desktop shell",
  );
  expect(readBridge).not.toHaveBeenCalled();
});

it.each([
  { location: { href: `https://${PR_PREVIEW_HOST}/` } },
  { location: { href: "https://studio.example/" }, __OPENMOTION_HOST__: {} },
  { location: { href: "https://preview.open-design.ai/" }, __OPENMOTION_HOST__: {} },
])("does not block ordinary web previews or ordinary desktop origins", (browser) => {
  expect(() => assertDesktopPreviewAllowed(browser as unknown as Window)).not.toThrow();
});
