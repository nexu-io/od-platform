// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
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
