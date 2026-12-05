// @vitest-environment happy-dom
import {
  CAPABILITIES_V1,
  type CapabilityId,
  type MountContext,
  type MountHandle,
} from "@opendesignai/contracts";
import { createFakeHost, type FakeHost } from "@opendesignai/contracts/testing";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectShell } from "../index.ts";
import {
  createI18n,
  createTracker,
  ShellProvider,
  useRouteDocumentTitle,
  useShellSdk,
} from "./index.ts";
import { render, settle } from "./render.fixture.ts";

type Events = { page_view: { page_name: "home" | "explore" } };

const WITHOUT_MODELS: CapabilityId[] = CAPABILITIES_V1.map((d) => d.id).filter(
  (id) => id !== "models@1",
);

const sent = (host: FakeHost) => host.state.tracked.map((event) => event.properties);
const home = { page_name: "home" } as const;

/** Spies on console.error; the tracker reports a conflict between bridges there. */
const reports = () => vi.spyOn(console, "error").mockImplementation(() => {});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("one tracker, several mounts (repro: one shared connection)", () => {
  it("a call reaches no other mount's bridge: with two bridges connected it sends nothing and says why", async () => {
    const error = reports();
    const first = createFakeHost({ product: "acme" });
    const second = createFakeHost({ product: "acme" });
    const { connect, track } = createTracker<Events>();
    connect(first.context());
    connect(second.context());
    await expect(track("page_view", home)).resolves.toBe("config_unavailable");
    expect(sent(first)).toEqual([]);
    expect(sent(second)).toEqual([]);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]?.[0])).toMatch(/different bridges/);
  });

  it("unmounting the newer mount leaves the older one connected", async () => {
    const first = createFakeHost({ product: "acme" });
    const second = createFakeHost({ product: "acme" });
    const { connect, track } = createTracker<Events>();
    connect(first.context());
    const disconnectSecond = connect(second.context());
    disconnectSecond();
    await expect(track("page_view", home)).resolves.toBe("queued");
    expect(sent(first)).toEqual([{ page_name: "home" }]);
    expect(sent(second)).toEqual([]);
  });
});

describe("one tracker, several mounts", () => {
  it("while two bridges are connected, send and flush send nothing either; one report per conflict", async () => {
    const error = reports();
    const first = createFakeHost({ product: "acme" });
    const second = createFakeHost({ product: "acme" });
    const { connect, track, send, flush } = createTracker<Events>();
    const disconnectFirst = connect(first.context());
    connect(second.context());
    expect(send("page_view", home)).toBeUndefined();
    await expect(flush()).resolves.toBe("disabled");
    await expect(track("page_view", home)).resolves.toBe("config_unavailable");
    expect(first.calls.concat(second.calls)).toEqual([]);
    expect(error).toHaveBeenCalledTimes(1);

    disconnectFirst(); // the conflict ends; the second mount has the tracker to itself
    await expect(track("page_view", { page_name: "explore" })).resolves.toBe("queued");
    expect(sent(second)).toEqual([{ page_name: "explore" }]);

    const disconnectThird = connect(createFakeHost({ product: "acme" }).context());
    await expect(track("page_view", home)).resolves.toBe("config_unavailable");
    expect(error).toHaveBeenCalledTimes(2); // a new conflict is reported again
    disconnectThird();
    await expect(flush()).resolves.toBe("accepted");
  });

  it("unmounting the older mount leaves the newer one connected", async () => {
    reports();
    const first = createFakeHost({ product: "acme" });
    const second = createFakeHost({ product: "acme" });
    const { connect, track } = createTracker<Events>();
    const disconnectFirst = connect(first.context());
    connect(second.context());
    disconnectFirst();
    await expect(track("page_view", home)).resolves.toBe("queued");
    expect(sent(first)).toEqual([]);
    expect(sent(second)).toEqual([{ page_name: "home" }]);
  });

  it("remounting: each mount's calls reach its own bridge, a stale disconnect changes nothing", async () => {
    const first = createFakeHost({ product: "acme" });
    const second = createFakeHost({ product: "acme" });
    const { connect, track } = createTracker<Events>();
    const disconnectFirst = connect(first.context());
    await track("page_view", home);
    disconnectFirst();
    const disconnectSecond = connect(second.context());
    disconnectFirst(); // called again, late: the second mount stays connected
    await track("page_view", { page_name: "explore" });
    disconnectSecond();
    await expect(track("page_view", home)).resolves.toBe("config_unavailable");
    connect(first.context());
    await track("page_view", home);
    expect(sent(first)).toEqual([{ page_name: "home" }, { page_name: "home" }]);
    expect(sent(second)).toEqual([{ page_name: "explore" }]);
  });

  it("a call that runs after its mount unmounted goes to the mount connected then", async () => {
    const first = createFakeHost({ product: "acme" });
    const second = createFakeHost({ product: "acme" });
    const { connect, track } = createTracker<Events>();
    const disconnectFirst = connect(first.context());
    // The first mount's code calls late, e.g. in a `then` or after a dynamic import().
    const late = Promise.withResolvers<void>();
    const fromFirst = late.promise.then(() => track("page_view", home));
    disconnectFirst();
    connect(second.context());
    late.resolve();
    await expect(fromFirst).resolves.toBe("queued");
    expect(sent(first)).toEqual([]);
    expect(sent(second)).toEqual([{ page_name: "home" }]);
  });

  it("mounts on one bridge (connected twice, as StrictMode does) share it without a conflict", async () => {
    const error = reports();
    const host = createFakeHost({ product: "acme" });
    const { connect, track } = createTracker<Events>();
    const disconnectFirst = connect(host.context());
    const disconnectSecond = connect(host.context());
    await expect(track("page_view", home)).resolves.toBe("queued");
    disconnectSecond();
    await expect(track("page_view", home)).resolves.toBe("queued");
    disconnectFirst();
    await expect(track("page_view", home)).resolves.toBe("config_unavailable");
    expect(sent(host)).toHaveLength(2);
    expect(error).not.toHaveBeenCalled();
  });

  it("one tracker per mount: each reaches its own bridge, whatever else is connected", async () => {
    const error = reports();
    const first = createFakeHost({ product: "acme" });
    const second = createFakeHost({ product: "acme" });
    const trackers = [createTracker<Events>(), createTracker<Events>()];
    trackers[0]?.connect(first.context());
    trackers[1]?.connect(second.context());
    await expect(trackers[0]?.track("page_view", home)).resolves.toBe("queued");
    await expect(trackers[1]?.track("page_view", { page_name: "explore" })).resolves.toBe("queued");
    expect(sent(first)).toEqual([{ page_name: "home" }]);
    expect(sent(second)).toEqual([{ page_name: "explore" }]);
    expect(error).not.toHaveBeenCalled();
  });
});

// A product as the migration guide writes it: module-level adapters, wired up in mount().
const tracker = createTracker<Events>();
const { track } = tracker;
const { I18nProvider, useI18n } = createI18n({
  languages: [
    { locale: "en", label: "English" },
    { locale: "de", label: "Deutsch" },
  ],
  translate: (locale, message) => `${message} (${locale})`,
});

function Page({ name }: { name: Events["page_view"]["page_name"] }) {
  const { t } = useI18n();
  const sdk = useShellSdk();
  useRouteDocumentTitle(name);
  useEffect(() => {
    void track("page_view", { page_name: name });
  }, [name]);
  return <p data-models={String(sdk?.models !== undefined)}>{t(name)}</p>;
}

async function mount(ctx: MountContext, name: "home" | "explore"): Promise<MountHandle> {
  const sdk = await connectShell(ctx.bridge);
  const disconnect = tracker.connect(ctx);
  const view = await render(
    <ShellProvider context={ctx} sdk={sdk}>
      <I18nProvider>
        <Page name={name} />
      </I18nProvider>
    </ShellProvider>,
  );
  return {
    unmount: async () => {
      await view.unmount();
      disconnect();
    },
  };
}

describe("a product with module-level adapters, mounted twice at once", () => {
  it("each mount keeps its own SDK, title and locale; neither unmount disturbs the other", async () => {
    const error = reports();
    const first = createFakeHost({ product: "acme" });
    const second = createFakeHost({ product: "acme", capabilities: WITHOUT_MODELS });
    const firstMount = await mount(first.context(), "home");
    const secondMount = await mount(second.context(), "explore");
    const [firstPage, secondPage] = [...document.querySelectorAll("p")];

    // Each mount's SDK has its own shell's list; titles and locales stay with their mount.
    expect([firstPage?.dataset.models, secondPage?.dataset.models]).toEqual(["true", "false"]);
    expect([first.state.title, second.state.title]).toEqual(["home", "explore"]);
    await settle(() => second.emit("i18n@1", "localeChanged", { locale: "de" }));
    expect([firstPage?.textContent, secondPage?.textContent]).toEqual([
      "home (en)",
      "explore (de)",
    ]);
    // The first page_view went to the first shell. The second mount's met two bridges, so it
    // went nowhere, and the tracker said so.
    expect(sent(first)).toEqual([{ page_name: "home" }]);
    expect(sent(second)).toEqual([]);
    expect(error).toHaveBeenCalledTimes(1);

    await firstMount.unmount(); // the older mount leaves first
    expect([first.state.title, second.state.title]).toEqual([null, "explore"]);
    expect(first.activeSubscriptions()).toBe(0);
    await settle(() => second.emit("i18n@1", "localeChanged", { locale: "en" }));
    expect(secondPage?.textContent).toBe("explore (en)");
    await expect(track("page_view", { page_name: "explore" })).resolves.toBe("queued");
    expect(sent(second)).toEqual([{ page_name: "explore" }]);

    await secondMount.unmount();
    expect(second.state.title).toBeNull();
    const again = await mount(first.context(), "explore"); // remount on the first shell
    expect(sent(first)).toEqual([{ page_name: "home" }, { page_name: "explore" }]);
    expect(document.querySelector("p")?.textContent).toBe("explore (en)");
    await again.unmount();
    expect(first.state.title).toBeNull();
    expect(error).toHaveBeenCalledTimes(1);
  });
});
