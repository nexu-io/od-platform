// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { watchLazyStyles } from "./lazy-styles.ts";
import type { ShellProduct } from "./catalog.ts";

vi.mock("../registry.ts", () => ({ shellAssetBase: "/motion/_shell" }));

const { settings } = (
  window as unknown as { happyDOM: { settings: { handleDisabledFileLoadingAsSuccess: boolean } } }
).happyDOM;
settings.handleDisabledFileLoadingAsSuccess = true;

it("matches packaged stylesheet paths under the mounted shell prefix", () => {
  const meta = document.createElement("meta");
  meta.name = "od-lazy-style";
  meta.dataset.product = "motion";
  meta.content = "assets/view.css";
  document.head.append(meta);
  const stop = watchLazyStyles(
    {
      name: "motion",
      basePath: "/motion",
      manifest: undefined,
      negotiation: undefined,
      features: {},
      source: { kind: "package", manifest: null, load: async () => null },
    },
    vi.fn<() => void>(),
  );
  const unrelated = add("/assets/view.css");
  const owned = add("/motion/_shell/assets/view.css");
  stop();
  expect(owned.isConnected).toBe(false);
  expect(unrelated.isConnected).toBe(true);
  unrelated.remove();
  meta.remove();
});

it("tracks remote CSS across cached mounts and ignores other releases and late insertions", async () => {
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
