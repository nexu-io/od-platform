// @vitest-environment happy-dom
import {
  CAPABILITIES_V1,
  type CapabilityId,
  type HostCapabilityDescriptor,
  type MountContext,
  type UniversalHostBridge,
} from "@opendesignai/contracts";
import { createFakeHost, type FakeHost } from "@opendesignai/contracts/testing";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectShell, type ShellSdk } from "../index.ts";
import { useShellBinding } from "./binding.ts";
import { ShellProvider, useRouteDocumentTitle, useShellSdk } from "./index.ts";
import { render, settle } from "./render.fixture.ts";

const WITHOUT_MODELS: CapabilityId[] = CAPABILITIES_V1.map((d) => d.id).filter(
  (id) => id !== "models@1",
);

/** What an SDK says about the shell's capabilities, as data attributes. */
function Shown({ sdk, bridges }: { sdk: ShellSdk | null | undefined; bridges?: Bridges }) {
  const name =
    sdk && bridges ? Object.keys(bridges).find((key) => bridges[key] === sdk.bridge) : undefined;
  return (
    <output
      data-sdk={sdk ? "connected" : String(sdk)}
      data-tracking={String(sdk?.available("tracking@1"))}
      data-models={String(sdk?.available("models@1"))}
      data-models-group={String(sdk ? sdk.models !== undefined : undefined)}
      {...(name ? { "data-bridge": name } : {})}
    />
  );
}
type Bridges = Record<string, UniversalHostBridge>;

/** The SDK the nearest ShellProvider holds internally, the one its adapters share. */
function BindingCapabilities() {
  return <Shown sdk={useShellBinding()?.sdk} />;
}

/** The SDK a product's component gets. */
function Capabilities({ bridges }: { bridges?: Bridges }) {
  return <Shown sdk={useShellSdk()} {...(bridges ? { bridges } : {})} />;
}

function Title({ title }: { title: string }) {
  useRouteDocumentTitle(title);
  return null;
}

const shown = (element: HTMLElement) => ({ ...element.querySelector("output")?.dataset });

const connected = (models: boolean) => ({
  sdk: "connected",
  tracking: "true",
  models: String(models),
  modelsGroup: String(models),
});
const NO_SDK = {
  sdk: "null",
  tracking: "undefined",
  models: "undefined",
  modelsGroup: "undefined",
};

/** The host's context with `capabilities` replaced, e.g. by one that fails. */
function withCapabilities(
  host: FakeHost,
  capabilities: () => Promise<HostCapabilityDescriptor[]>,
): MountContext {
  const context = host.context();
  return { ...context, bridge: { ...context.bridge, capabilities } };
}

const capabilityCalls = (host: FakeHost) =>
  host.calls.filter((call) => call.kind === "capabilities").length;

const inShell = (context: MountContext, children: ReactNode, sdk?: ShellSdk) =>
  sdk ? (
    <ShellProvider context={context} sdk={sdk}>
      {children}
    </ShellProvider>
  ) : (
    <ShellProvider context={context}>{children}</ShellProvider>
  );

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("the SDK a ShellProvider holds (repro: built from an empty capability list)", () => {
  it("has the shell's capability list once mounted, models@1 included", async () => {
    const host = createFakeHost({ product: "acme" });
    const view = await render(inShell(host.context(), <BindingCapabilities />));
    await settle();
    expect(shown(view.element)).toEqual(connected(true));
    await view.unmount();
  });

  it("from a shell without models@1: the core capabilities are offered, models is undefined", async () => {
    const host = createFakeHost({ product: "acme", capabilities: WITHOUT_MODELS });
    const view = await render(inShell(host.context(), <BindingCapabilities />));
    await settle();
    expect(shown(view.element)).toEqual(connected(false));
    await view.unmount();
  });
});

describe("useShellSdk with the SDK the mount connected (ShellProvider `sdk`)", () => {
  it.each([
    ["offers models@1", undefined, true],
    ["lacks models@1", WITHOUT_MODELS, false],
  ] as const)(
    "a shell that %s: the list applies from the first render",
    async (_, capabilities, models) => {
      const host = createFakeHost({ product: "acme", ...(capabilities ? { capabilities } : {}) });
      const context = host.context();
      const sdk = await connectShell(context.bridge);
      const firstRender: string[] = [];
      function FirstRender() {
        const seen = useShellSdk();
        if (firstRender.length === 0) firstRender.push(seen === sdk ? "given sdk" : String(seen));
        return null;
      }
      const view = await render(
        inShell(
          context,
          <>
            <FirstRender />
            <Capabilities />
          </>,
          sdk,
        ),
      );
      expect(firstRender).toEqual(["given sdk"]);
      expect(shown(view.element)).toEqual(connected(models));
      expect(capabilityCalls(host)).toBe(1); // the mount's own; the provider asks for none
      await view.unmount();
    },
  );

  it("throws when the SDK is connected to another bridge than the context's", async () => {
    const host = createFakeHost({ product: "acme" });
    const other = await connectShell(createFakeHost({ product: "acme" }).bridge);
    await expect(render(inShell(host.context(), <Capabilities />, other))).rejects.toThrow(
      /another bridge than `context.bridge`/,
    );
  });
});

describe("useShellSdk without `sdk`: the provider connects itself", () => {
  it("is null until the shell lists its capabilities, while the adapters already work", async () => {
    const host = createFakeHost({ product: "acme" });
    const list = Promise.withResolvers<HostCapabilityDescriptor[]>();
    const context = withCapabilities(host, () => list.promise);
    const view = await render(
      inShell(
        context,
        <>
          <Title title="Library" />
          <Capabilities />
        </>,
      ),
    );
    expect(shown(view.element)).toEqual(NO_SDK);
    expect(host.state.title).toBe("Library");
    await settle(() => list.resolve([...host.offer().capabilities]));
    expect(shown(view.element)).toEqual(connected(true));
    await view.unmount();
    // The title went up once and came down once: the list arriving changed nothing for it.
    expect(host.calls.filter((call) => call.kind === "invoke").map((call) => call.params)).toEqual([
      { title: "Library" },
      { title: null },
    ]);
  });

  it.each([
    ["rejects", () => Promise.reject(new Error("no list"))],
    [
      "throws",
      () => {
        throw new Error("no list");
      },
    ],
    ["answers something other than a list", () => Promise.resolve({ capabilities: [] })],
    ["answers a list whose entries are not descriptors", () => Promise.resolve([null])],
  ] as const)(
    "when capabilities() %s, the SDK offers nothing and its core groups still call the shell",
    async (_, capabilities) => {
      const host = createFakeHost({ product: "acme" });
      const context = withCapabilities(
        host,
        capabilities as () => Promise<HostCapabilityDescriptor[]>,
      );
      const sdks: ShellSdk[] = [];
      function Keep() {
        const sdk = useShellSdk();
        if (sdk && !sdks.includes(sdk)) sdks.push(sdk);
        return null;
      }
      const view = await render(
        inShell(
          context,
          <>
            <Title title="Library" />
            <Capabilities />
            <Keep />
          </>,
        ),
      );
      await settle();
      expect(shown(view.element)).toEqual({
        ...connected(false),
        tracking: "false",
      });
      expect(host.state.title).toBe("Library");
      await expect(sdks[0]?.session.getAccount()).resolves.toMatchObject({ ok: true });
      await view.unmount();
    },
  );

  it("stays null while capabilities() never answers; the adapters work without it", async () => {
    const host = createFakeHost({ product: "acme" });
    const context = withCapabilities(host, () => new Promise(() => {}));
    const view = await render(
      inShell(
        context,
        <>
          <Title title="Library" />
          <Capabilities />
        </>,
      ),
    );
    await settle();
    expect(shown(view.element)).toEqual(NO_SDK);
    expect(host.state.title).toBe("Library");
    await view.unmount();
    expect(host.state.title).toBeNull();
  });

  it("never shows an SDK of the previous bridge when the context's bridge changes", async () => {
    const first = createFakeHost({ product: "acme" });
    const second = createFakeHost({ product: "acme", capabilities: WITHOUT_MODELS });
    const list = Promise.withResolvers<HostCapabilityDescriptor[]>();
    const secondContext = withCapabilities(second, () => list.promise);
    const bridges = { first: first.bridge, second: secondContext.bridge };
    const view = await render(inShell(first.context(), <Capabilities bridges={bridges} />));
    await settle();
    expect(shown(view.element)).toEqual({ ...connected(true), bridge: "first" });
    await view.rerender(inShell(secondContext, <Capabilities bridges={bridges} />));
    expect(shown(view.element)).toEqual(NO_SDK);
    await settle(() => list.resolve([...second.offer().capabilities]));
    expect(shown(view.element)).toEqual({ ...connected(false), bridge: "second" });
    await view.unmount();
  });

  it("is null outside a ShellProvider", async () => {
    const view = await render(<Capabilities />);
    expect(shown(view.element)).toEqual(NO_SDK);
    await view.unmount();
  });
});
