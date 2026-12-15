// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { watchLazyStyles } from "./lazy-styles.ts";
import type { ShellProduct } from "./catalog.ts";

it("tracks remote CSS across cached mounts and ignores other releases and late insertions", async () => {
  const { settings } = (
    window as unknown as { happyDOM: { settings: { handleDisabledFileLoadingAsSuccess: boolean } } }
  ).happyDOM;
  settings.handleDisabledFileLoadingAsSuccess = true;
  const product: ShellProduct = {
    name: "game",
    basePath: "/studios/game",
    manifest: undefined,
    negotiation: undefined,
    features: {},
    source: {
      kind: "remote",
      manifest: null,
      load: async () => null,
      ownsLazyStyle: (url) => url.pathname.startsWith("/lazy/"),
    },
  };
  const fail = vi.fn<() => void>();
  const stop = watchLazyStyles(product, fail);
  const other = add("/entry.css");
  const chat = add("/lazy/chat.css");

  stop();
  expect(chat.isConnected).toBe(false);
  expect(other.isConnected).toBe(true);
  const late = add("/lazy/late.css");
  await vi.waitFor(() => expect(late.isConnected).toBe(false));
  expect(fail).not.toHaveBeenCalled();
  const again = watchLazyStyles(product, fail);
  expect(chat.isConnected).toBe(true);
  expect(late.isConnected).toBe(true);
  chat.dispatchEvent(new Event("error"));
  expect(fail).toHaveBeenCalledOnce();
  again();
  expect(chat.isConnected).toBe(false);
  other.remove();
});

function add(path: string) {
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = path;

  document.head.append(link);
  return link;
}
