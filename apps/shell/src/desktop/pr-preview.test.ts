import { expect, it, vi } from "vitest";
import { PR_PREVIEW_HOST } from "../../../../registry/pr-preview.ts";
import { assertDesktopPreviewAllowed } from "./pr-preview.ts";

it.each(
  [
    PR_PREVIEW_HOST,
    "od-pr-product-42.powerformer.net",
    "od-pr-product-42.gr-a.powerformer.net",
  ].flatMap((host) => ["__OPENMOTION_HOST__", "__OD_HOST__"].map((global) => ({ host, global }))),
)("blocks desktop startup on preview host $host before reading $global", ({ host, global }) => {
  const readBridge = vi.fn<() => unknown>();
  const browser = {
    location: { href: `https://${host}/` },
    get [global]() {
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
  { location: { href: "https://studio.example/" }, __OD_HOST__: {} },
  { location: { href: "https://preview.open-design.ai/" }, __OPENMOTION_HOST__: {} },
])("does not block ordinary web previews or ordinary desktop origins", (browser) => {
  expect(() => assertDesktopPreviewAllowed(browser as unknown as Window)).not.toThrow();
});
