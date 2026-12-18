// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { MountContext } from "@opendesignai/contracts";
import * as productLoader from "../products/load.ts";
import { signedInPayload, stubLocation } from "../session/session-browser.fixture.ts";
import { ogsdApi, ogsdBase } from "../../../../registry/ogsd-game.ts";
import { loadDevProducts } from "../products/dev-loader.ts";
import { installHistoryCoordinator } from "../routing/history.ts";
import { createShell } from "../shell.ts";
import { ShellContext } from "./context.ts";
import { ProductRoute } from "./ProductRoute.tsx";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function refuseProduct(name: string, version: unknown, enabled: boolean) {
  vi.stubEnv("VITE_OD_DEV_RUNTIME", enabled ? "1" : "0");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const loader = await loadDevProducts(async () =>
    Response.json({
      devRuntimeVersion: "1.2.3",
      contractsVersion: "4.5.6",
      products: [
        {
          manifest: {
            name,
            version,
            specVersion: "1",
            od: {
              kind: "product",
              capabilities: ["session@1", "widget@2"],
              optionalCapabilities: ["models@1"],
              app: { mount: { version: "1", expose: "./App" } },
            },
          },
          manifestPath: "packages/alpha/open-design.json",
          entryUrl: "/src/App.ts",
        },
      ],
    }),
  );
  const history = installHistoryCoordinator();
  const shell = createShell({
    registry: { products: [{ name }] },
    loaders: [loader],
    history,
    languages: ["en"],
    ask: () => false,
    setDocumentTitle() {},
    defaultTitle: "OpenDesign",
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ShellContext value={shell}>
          <ProductRoute product={shell.products[0]!} />
        </ShellContext>,
      ),
    );
    expect(container.querySelector('[data-od-notice="refused"]')).not.toBeNull();
    return { panel: container.querySelector('[data-testid="od-dev-negotiation-panel"]'), warn };
  } finally {
    await act(() => root.unmount());
    history.dispose();
  }
}

it("shows and logs the development negotiation details with a version-independent update command", async () => {
  const { panel, warn } = await refuseProduct("alpha", "1.0.0", true);
  expect(panel).not.toBeNull();
  const details = Array.from(panel!.querySelectorAll("dl div"), (row) => row.textContent);
  expect(details).toEqual([
    "@opendesignai/dev-runtime1.2.3",
    "@opendesignai/contracts4.5.6",
    "Manifestpackages/alpha/open-design.json",
    "Outcomemissing-required-capabilities",
    "Missing required capabilitieswidget@2",
    "Missing optional capabilitiesmodels@1",
    "Degraded capabilitiessession@1",
  ]);
  expect(panel!.querySelector("code")?.textContent).toBe(
    "npm install -D @opendesignai/dev-runtime@alpha",
  );
  expect(warn).toHaveBeenCalledWith(
    "[od-dev-runtime] capability negotiation refused",
    expect.objectContaining({
      outcome: "missing-required-capabilities",
      missingRequired: ["widget@2"],
      missingOptional: ["models@1"],
      degraded: ["session@1"],
    }),
  );
});

it("shows the manifest field and error when validation refuses the product", async () => {
  const { panel } = await refuseProduct("invalid", null, true);
  expect(panel?.querySelector('[aria-label="Manifest problems"] li')?.textContent).toBe(
    "version must be a non-empty string (got null)",
  );
});

it("keeps the existing refusal notice when development negotiation is disabled", async () => {
  const { panel, warn } = await refuseProduct("beta", "1.0.0", false);
  expect(panel).toBeNull();
  expect(warn).not.toHaveBeenCalled();
});

it("aborts the Game popup before a slow product unmount finishes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  stubLocation(ogsdBase);
  const send = vi.fn<typeof fetch>(async () => Response.json({}, { status: 401 }));
  vi.stubGlobal("fetch", send);
  const history = installHistoryCoordinator();
  const shell = createShell({
    registry: {
      products: [{ name: "game" }],
      ogsdGame: true,
      services: { product: ogsdApi, auth: "/auth" },
    },
    loaders: [],
    history,
    ask: () => false,
    setDocumentTitle() {},
    defaultTitle: "OpenDesign",
  });
  const mounted = Promise.withResolvers<MountContext>();
  const slow = Promise.withResolvers<void>();
  const unmount = vi.fn<() => Promise<void>>(() => slow.promise);
  vi.spyOn(productLoader, "loadProductModule").mockResolvedValue({
    status: "ready",
    module: {
      mount(_, context) {
        mounted.resolve(context);
        return { unmount };
      },
    },
  });
  const root = createRoot(document.createElement("div"));
  shell.storage.set("auth.silent-opt-out", "1");
  try {
    await shell.session.getAccount();
    await act(async () =>
      root.render(
        <ShellContext value={shell}>
          <ProductRoute product={shell.products[0]!} />
        </ShellContext>,
      ),
    );
    const { bridge } = await mounted.promise;
    const child = { closed: false, close: vi.fn<() => void>() } as unknown as Window;
    const open = vi.spyOn(window, "open").mockReturnValue(child);
    const listen = vi.spyOn(window, "addEventListener");
    const result = bridge.invoke("chrome@1", "requestSignIn", {
      popup: true,
      intent: { action: "like", returnTo: ogsdBase, idempotencyKey: "pending" },
    });
    const id = new URL(String(open.mock.calls[0]?.[0]), location.origin).searchParams.get(
      "popup_id",
    );
    const handler = listen.mock.calls.find(([name]) => name === "message")?.[1];
    if (typeof handler !== "function") throw new Error("Missing popup listener");
    await act(() => root.unmount());
    expect(unmount).toHaveBeenCalledOnce();
    send.mockResolvedValueOnce(Response.json(signedInPayload()));
    handler(
      new MessageEvent("message", {
        origin: location.origin,
        source: child,
        data: { type: "om:auth-popup-result", status: "success", attemptId: id, ts: Date.now() },
      }),
    );
    expect(await result).toMatchObject({ ok: false, error: { code: "ABORTED" } });
    expect(child.close).toHaveBeenCalledOnce();
    expect(shell.session.snapshot().account.state).toBe("signed-out");
    expect(shell.session.intents.read()).toBeNull();
  } finally {
    slow.resolve();
    shell.storage.remove("auth.silent-opt-out");
    shell.session.dispose();
    history.dispose();
  }
});
