import { OpenFeature } from "@openfeature/web-sdk";
import { createFakeHost } from "@opendesignai/contracts/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  connectShell,
  createProductFeatures,
  createShellFeatures,
  type FeatureEvaluation,
} from "./index.ts";

const document = Object.assign(new EventTarget(), {
  visibilityState: "visible",
  querySelector: () => null,
});
const send = vi.fn<typeof fetch>();
const instances: MockStream[] = [];

class MockStream extends EventTarget {
  closed = false;
  readonly path: string;
  constructor(path: string) {
    super();
    this.path = path;
    instances.push(this);
  }
  close() {
    this.closed = true;
  }
  event(name: string) {
    this.dispatchEvent(new Event(name));
  }
}
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const bulk = (value: boolean, etag = '"one"') =>
  Response.json(
    {
      flags: [{ key: "probe", value, reason: value ? "STATIC" : "DISABLED" }],
    },
    { headers: { ETag: etag } },
  );

beforeEach(() => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
  vi.stubGlobal("document", document);
  vi.stubGlobal("EventSource", MockStream);
  vi.stubGlobal("fetch", send.mockReset());
  document.visibilityState = "visible";
  instances.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("isolates simultaneous product mounts and shell context, transport, reports and disposal", async () => {
  const a = createFakeHost({ product: "alpha" });
  const b = createFakeHost({ product: "beta" });
  const globalProvider = OpenFeature.getProvider();
  await OpenFeature.setContext({ region: "global" });
  send.mockImplementation(async (_url, init) => {
    const { context } = JSON.parse(String(init?.body));
    return bulk(context.product === "alpha");
  });
  const reportA = vi.fn<(event: FeatureEvaluation) => void>();
  const reportB = vi.fn<(event: FeatureEvaluation) => void>();
  const [sdkA, sdkB] = await Promise.all([connectShell(a.bridge), connectShell(b.bridge)]);
  const [first, second, shell] = await Promise.all([
    createProductFeatures(sdkA, {
      context: { region: "a" },
      report: reportA,
    }),
    createProductFeatures(sdkB, {
      context: { region: "b", other: true },
      report: reportB,
    }),
    createShellFeatures({ context: { region: "shell" } }),
  ]);
  await tick();
  expect(first.getBoolean("probe")).toBe(true);
  expect(second.getBoolean("probe")).toBe(false);
  expect(shell.getBoolean("probe")).toBe(false);
  expect(reportA).toHaveBeenLastCalledWith({
    product: "alpha",
    nodeId: "probe",
    value: true,
    reason: "STATIC",
    observedAt: expect.any(String),
  });
  expect(reportB).toHaveBeenCalledOnce();
  await first.setContext({ region: "updated", other: false });
  expect(first.getContext()).toEqual({ region: "updated", other: false });
  expect(second.getContext()).toEqual({ region: "b", other: true });
  expect(shell.getContext()).toEqual({ region: "shell" });
  expect(OpenFeature.getContext()).toEqual({ region: "global" });
  expect(OpenFeature.getProvider()).toBe(globalProvider);
  await tick();
  const listener = vi.fn<() => void>();
  first.subscribe(listener);
  const oldStream = instances.at(-1)!;
  await first.dispose();
  expect(a.activeSubscriptions()).toBe(0);
  expect(first.getBoolean("probe")).toBe(false);
  expect(oldStream.closed).toBe(true);
  oldStream.event("refresh");
  await tick(2_000);
  expect(listener).not.toHaveBeenCalled();
  expect(b.activeSubscriptions()).toBe(1);
  expect(second.getBoolean("probe")).toBe(false);
  await Promise.all([second.dispose(), shell.dispose()]);
  expect(b.activeSubscriptions()).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  expect(instances.every(({ closed }) => closed)).toBe(true);
  await OpenFeature.setContext({});
});

it("refetches on SSE, polls with ETag after disconnect, reconnects to SSE and closes all work", async () => {
  send.mockResolvedValueOnce(bulk(true));
  const sdk = await connectShell(createFakeHost({ product: "alpha" }).bridge);
  const client = await createProductFeatures(sdk);
  const listener = vi.fn<() => void>();
  client.subscribe(listener);
  await tick();
  expect(client.getBoolean("probe")).toBe(true);
  const stream = instances[0]!;
  stream.event("connected");
  await tick();
  expect(send).toHaveBeenCalledOnce();
  send.mockResolvedValueOnce(bulk(false, '"two"'));
  vi.spyOn(Math, "random").mockReturnValueOnce(0.5);
  stream.event("refresh");
  await tick(149);
  expect(send).toHaveBeenCalledOnce();
  await tick(1);
  expect(client.getBoolean("probe")).toBe(false);
  expect(listener).toHaveBeenCalledTimes(2);
  send.mockImplementation(
    async () => new Response(null, { status: 304, headers: { ETag: 'W/"two"' } }),
  );
  stream.event("error");
  await tick();
  expect(stream.closed).toBe(true);
  expect(new Headers(send.mock.lastCall?.[1]?.headers).get("if-none-match")).toBe('"two"');
  await tick(6_000);
  expect(instances).toHaveLength(2);
  expect(listener).toHaveBeenCalledTimes(2);
  const restored = instances[1]!;
  send.mockResolvedValueOnce(bulk(true, '"three"'));
  restored.event("refresh");
  await tick();
  expect(client.getBoolean("probe")).toBe(true);
  const previous = send.mock.calls.length;
  await tick(2_000);
  expect(send.mock.calls).toHaveLength(previous);
  await client.dispose();
  expect(vi.getTimerCount()).toBe(0);
  expect(restored.closed).toBe(true);
});

it("fails closed on a stalled request, account change, malformed response and visibility loss", async () => {
  const host = createFakeHost({ product: "alpha" });
  const report = vi.fn<(event: FeatureEvaluation) => void>();
  send.mockResolvedValueOnce(bulk(true));
  const client = await createProductFeatures(await connectShell(host.bridge), { report });
  await tick();
  expect(client.getBoolean("probe")).toBe(true);
  const late = Promise.withResolvers<Response>();
  send.mockReturnValueOnce(late.promise);
  instances[0]!.event("refresh");
  await tick(2_000);
  expect(client.getBoolean("probe")).toBe(false);
  expect(report).toHaveBeenLastCalledWith(
    expect.objectContaining({ errorCode: "GENERAL", value: false }),
  );
  host.emit("session@1", "accountChanged", { state: "signed-out" });
  late.resolve(bulk(true));
  await tick();
  expect(client.getBoolean("probe")).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
  send.mockResolvedValueOnce(
    Response.json(
      { flags: [{ key: "probe", value: true, reason: "DISABLED" }] },
      { headers: { ETag: '"bad"' } },
    ),
  );
  host.emit("session@1", "accountChanged", { state: "signed-in" });
  await tick();
  expect(client.getBoolean("probe")).toBe(false);
  document.visibilityState = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
  expect(vi.getTimerCount()).toBe(0);
  await client.dispose();
  expect(host.activeSubscriptions()).toBe(0);
});

it("stops permanently on an old or non-Test gateway until the mount context restarts", async () => {
  const report = vi.fn<(event: FeatureEvaluation) => void>();
  send.mockResolvedValue(new Response(null, { status: 404 }));
  const client = await createShellFeatures({ report });
  await tick();
  expect(client.getBoolean("probe")).toBe(false);
  expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ reason: "DISABLED" }));
  expect(vi.getTimerCount()).toBe(0);
  expect(instances[0]?.closed).toBe(true);
  await tick(20_000);
  expect(send).toHaveBeenCalledOnce();
  await client.dispose();
});

it("times out a silent SSE, expires the local lease and reuses a cleaned domain slot", async () => {
  const slots = vi.spyOn(OpenFeature, "setProviderAndWait");
  send.mockResolvedValueOnce(bulk(true));
  const client = await createShellFeatures({ context: { name: "first" } });
  const firstDomain = slots.mock.calls[0]?.[0];
  await tick();
  expect(client.getBoolean("probe")).toBe(true);
  send.mockReturnValue(new Promise<Response>(() => {}));
  await tick(4_000);
  expect(instances[0]?.closed).toBe(true);
  expect(client.getBoolean("probe")).toBe(true);
  await tick(999);
  expect(client.getBoolean("probe")).toBe(true);
  await tick(1);
  expect(client.getBoolean("probe")).toBe(false);
  const disposing = client.dispose();
  expect(client.dispose()).toBe(disposing);
  await disposing;
  expect(vi.getTimerCount()).toBe(0);
  send.mockResolvedValueOnce(bulk(false));
  const second = await createShellFeatures({ context: { name: "second" } });
  expect(slots.mock.lastCall?.[0]).toBe(firstDomain);
  expect(second.getContext()).toEqual({ name: "second" });
  expect(client.getContext()).toEqual({});
  await tick();
  expect(second.getBoolean("probe")).toBe(false);
  await second.dispose();
});

const production = "https://open-design.ai";
const preview = "https://pr-659.open-design-landing-staging.pages.dev";
const game = { studio: "game", serviceBase: "/studio/_api/game", exitOrigin: production };
const motion = { studio: "motion", serviceBase: "/studio/_api/motion", exitOrigin: production };
it.each([
  [{ shellAssetPrefix: "/motion/_shell" }, production, "/motion", "/motion/_shell"],
  [game, production, "/studio/game/", game.serviceBase],
  [motion, production, "/studio/motion/editor/a", motion.serviceBase],
  [{ ...game, exitOrigin: preview, testOverlay: true }, preview, "/studio/game", game.serviceBase],
  [{ ...motion, exitOrigin: undefined }, preview, "/studio/motion", ""],
  [motion, preview, "/studio/motion", ""],
  [game, production, "/studio/motion", ""],
  [{ ...game, serviceBase: motion.serviceBase }, production, "/studio/game", ""],
  [
    { ...game, exitOrigin: "http://bad.invalid", testOverlay: true },
    "http://bad.invalid",
    "/studio/game",
    "",
  ],
] as const)(
  "keeps flag polling and the event stream scoped to %j on %s%s",
  async (registry, origin, pathname, prefix) => {
    vi.stubGlobal(
      "document",
      Object.assign(new EventTarget(), {
        visibilityState: "visible",
        location: { origin, pathname },
        querySelector: (selector: string) =>
          selector.includes("od-public-registry")
            ? { textContent: JSON.stringify(registry) }
            : null,
      }),
    );
    send.mockResolvedValueOnce(bulk(true));
    const shell = await createShellFeatures();
    try {
      await tick();
      expect(send.mock.calls[0]?.[0]).toBe(prefix + "/ofrep/v1/evaluate/flags");
      expect(instances[0]?.path).toBe(prefix + "/__od/features/v1/events");
    } finally {
      await shell.dispose();
    }
  },
);
