import { afterEach, expect, it, vi } from "vitest";
import { createProductBridge, offerOf } from "../bridge/product-bridge.ts";
import { createShell, shellOffer } from "../shell.ts";

function providers(product: string | undefined) {
  return createShell({
    registry: { products: [], ...(product && { services: { product } }) },
    loaders: [],
    history: {
      href: () => "/",
      subscribe: () => () => {},
      index: () => null,
      entryKey: () => "default",
      entryId: () => "default",
      syncRouters() {},
      setPopHandler() {},
      whenRestored: () => Promise.resolve(true),
      dispose() {},
    },
    languages: ["en"],
    ask: () => true,
    setDocumentTitle() {},
    defaultTitle: "Fixture",
  }).providersFor("caller");
}

afterEach(() => vi.unstubAllGlobals());

it.each([
  { product: undefined, statuses: ["degraded"] },
  { product: "/service", statuses: ["available", "available"] },
])(
  "offers the same billing and models statuses in the bridge and handshake for $product",
  ({ product, statuses }) => {
    for (const offer of [offerOf(providers(product)), shellOffer(product)]) {
      const capabilities = offer.capabilities.filter(
        ({ name }) => name === "billing" || name === "models",
      );
      expect(capabilities.map(({ status }) => status)).toEqual(statuses);
    }
  },
);

it("reads the upstream resolution cap for the same model on each request", async () => {
  const { bridge } = createProductBridge("caller", providers("/service"));
  const send = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", send);
  for (const [cap, expected] of [
    ["1K", "1K"],
    ["4K", "4K"],
    ["unknown", null],
    [null, null],
  ]) {
    send.mockResolvedValueOnce(Response.json({ cap }));
    await expect(
      bridge.invoke("billing@1", "getResolutionCap", { modelId: "same/model" }),
    ).resolves.toEqual({ ok: true, data: { cap: expected } });
    expect(send.mock.lastCall?.[0]).toBe("/service/account/resolution-cap?modelId=same%2Fmodel");
  }
});

it("maps upstream catalog responses and retains defaults in the legacy fallback", async () => {
  const { bridge } = createProductBridge("caller", providers("/service"));
  const send = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", send);
  const read = () => bridge.invoke("models@1", "listModels", { refresh: true });
  send.mockResolvedValueOnce(new Response(null, { status: 404 }));
  send.mockResolvedValueOnce(
    Response.json({
      mode: "opendesign",
      models: [{ provider: "p", modelId: "m", label: "M", modality: "image" }],
      defaults: { image: "p:m" },
    }),
  );
  await expect(read()).resolves.toMatchObject({
    ok: true,
    data: { status: "ready", gateway: "opendesign", defaults: { image: "p:m" } },
  });
  expect(send.mock.calls.map(([url]) => url)).toEqual([
    "/service/models/catalog?refresh=true",
    "/service/models?refresh=true",
  ]);
  for (const [response, status] of [
    [Response.json({ models: [] }), "empty"],
    [new Response(null, { status: 401 }), "auth-required"],
    [new Response(null, { status: 503 }), "unavailable"],
  ] as const) {
    send.mockResolvedValueOnce(response);
    await expect(read()).resolves.toMatchObject({
      ok: true,
      data: { status, models: [], defaults: {} },
    });
  }
});
