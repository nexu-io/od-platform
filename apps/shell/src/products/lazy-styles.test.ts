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
  stop!();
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

  stop!();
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
  again!();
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

function sharedProduct(name: string): ShellProduct {
  return {
    name,
    basePath: "/" + name,
    manifest: undefined,
    negotiation: undefined,
    features: {},
    source: {
      kind: "remote",
      manifest: null,
      load: async () => null,
      ownsLazyStyle: (url) => url.pathname.startsWith("/shared/"),
    },
  };
}

it("holds a shared link for the last owner and never claims host styles", async () => {
  const first = sharedProduct("first");
  const second = sharedProduct("second");
  const fail = vi.fn<() => void>();
  const leaveFirst = watchLazyStyles(first, fail)!;
  const host = add("/shared/style.css");
  host.setAttribute("data-od-host", "");
  const shared = add("/shared/style.css");
  const leaveSecond = watchLazyStyles(second, fail)!;
  leaveFirst();
  expect(shared.isConnected).toBe(true);
  leaveSecond();
  expect(shared.isConnected).toBe(false);
  expect(host.isConnected).toBe(true);
  const remount = watchLazyStyles(second, fail)!;
  expect(shared.isConnected).toBe(true);
  const late = add("/shared/late.css");
  await Promise.resolve();
  expect(late.isConnected).toBe(true);
  remount();
  expect(late.isConnected).toBe(false);
  expect(host.isConnected).toBe(true);
  host.remove();
});

it("ignores stale cleanups, duplicate links and errors on replaced nodes", async () => {
  const product = sharedProduct("third");
  const original = vi.fn<() => void>();
  const current = vi.fn<() => void>();
  const stop = watchLazyStyles(product, original)!;
  const old = add("/shared/panel.css");
  const release = watchLazyStyles(product, current)!;
  const next = add("/shared/panel.css");
  await vi.waitFor(() => expect(old.isConnected).toBe(false));
  stop();
  stop();
  expect(next.isConnected).toBe(true);
  old.dispatchEvent(new Event("error"));
  expect(current).not.toHaveBeenCalled();
  next.dispatchEvent(new Event("error"));
  expect(original).not.toHaveBeenCalled();
  expect(current).toHaveBeenCalledOnce();
  release();
  expect(next.isConnected).toBe(false);
  expect(watchLazyStyles(product, current)).toBeUndefined();
  expect(current).toHaveBeenCalledTimes(2);
});
