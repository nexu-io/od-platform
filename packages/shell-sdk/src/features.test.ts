import { createFakeHost } from "@opendesignai/contracts/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  connectShell,
  subscribeFeatureDecision,
  type FeatureDecision,
  type FeatureObservation,
} from "./index.ts";

const node = "motion.platform.flag-probe";
const digest = "a".repeat(64);
const enabled = { value: true, reason: "STATIC", generation: 1, digest };
const disabled = { value: false, reason: "DISABLED" };
const failure = { value: false, reason: "ERROR" };
const send = vi.fn<typeof fetch>();
const document = Object.assign(new EventTarget(), {
  visibilityState: "visible",
  querySelector: () => null,
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", send.mockReset());
  vi.stubGlobal("document", document);
  document.visibilityState = "visible";
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function setup(support = true) {
  const host = createFakeHost({
    product: "alpha",
    capabilities: support ? ["session@1", "models@1"] : ["session@1"],
  });
  const listener = vi.fn<(decision: FeatureDecision) => void>();
  const report = vi.fn<(event: FeatureObservation) => void>();
  const stop = subscribeFeatureDecision(await connectShell(host.bridge), node, listener, {
    capability: "models@1",
    report,
  });
  return { host, listener, report, stop };
}
it("starts off, observes enable, off and kill, and sends no identity", async () => {
  send
    .mockResolvedValueOnce(json(disabled))
    .mockResolvedValueOnce(json({ ...enabled, accountId: "ignored" }))
    .mockResolvedValueOnce(json({ ...disabled, generation: 2, digest }))
    .mockResolvedValueOnce(json({ ...disabled, generation: 3, digest }));
  const { listener, report, stop } = await setup();
  expect(listener).toHaveBeenLastCalledWith(disabled);
  expect(send.mock.calls[0]?.[0]).toBe(`/__od/features/v1/${node}`);
  expect(send.mock.calls[0]?.[1]).toMatchObject({
    mode: "same-origin",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
  });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(listener).toHaveBeenLastCalledWith(enabled);
  expect(report.mock.lastCall?.[0]).toEqual({
    ...enabled,
    nodeId: node,
    observedAt: expect.any(String),
  });
  for (const generation of [2, 3]) {
    await vi.advanceTimersByTimeAsync(5_000);
    expect(listener).toHaveBeenLastCalledWith({ ...disabled, generation, digest });
  }
  stop();
});

it.each([401, 404, 500])("removes an allow on HTTP %s", async (status) => {
  send.mockResolvedValueOnce(json(enabled)).mockResolvedValueOnce(json(enabled, status));
  const { listener, stop } = await setup();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(listener).toHaveBeenLastCalledWith(failure);
  expect(vi.getTimerCount()).toBe(status === 404 ? 0 : 1);
  stop();
});

it("requires compatible support and valid registration", async () => {
  send
    .mockResolvedValueOnce(json(enabled))
    .mockResolvedValueOnce(json({ ...enabled, generation: 0 }));
  const { listener, stop } = await setup(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(listener).toHaveBeenLastCalledWith({ ...enabled, ...disabled });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(listener).toHaveBeenLastCalledWith(failure);
  stop();
});

it("expires an allow on timeout and discards a late response on account change", async () => {
  const late = Promise.withResolvers<Response>();
  const oldSession = Promise.withResolvers<Response>();
  send
    .mockResolvedValueOnce(json(enabled))
    .mockReturnValueOnce(late.promise)
    .mockReturnValueOnce(oldSession.promise)
    .mockResolvedValueOnce(json(disabled));
  const { host, listener, report, stop } = await setup();
  await vi.advanceTimersByTimeAsync(5_000);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(listener).toHaveBeenLastCalledWith(failure);
  await vi.advanceTimersByTimeAsync(5_000);
  host.emit("session@1", "accountChanged", { state: "signed-in" });
  oldSession.resolve(json(enabled));
  late.resolve(json(enabled));
  await vi.advanceTimersByTimeAsync(0);
  expect(listener).toHaveBeenLastCalledWith(disabled);
  expect(report).toHaveBeenCalledTimes(3);
  host.emit("session@1", "accountChanged", { state: "signed-out" });
  expect(vi.getTimerCount()).toBe(0);
  stop();
  expect(host.activeSubscriptions()).toBe(0);
});

it("clears the visible decision when hidden, then refreshes when visible", async () => {
  send
    .mockResolvedValueOnce(json(enabled))
    .mockResolvedValueOnce(json({ ...enabled, generation: 2 }));
  const { listener, stop } = await setup();
  await vi.advanceTimersByTimeAsync(0);
  expect(listener).toHaveBeenLastCalledWith(enabled);
  document.visibilityState = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
  expect(listener).toHaveBeenLastCalledWith(disabled);
  expect(vi.getTimerCount()).toBe(0);
  document.visibilityState = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(0);
  expect(listener).toHaveBeenLastCalledWith({ ...enabled, generation: 2 });
  stop();
});

it("rejects lower generations and conflicting digests", async () => {
  send
    .mockResolvedValueOnce(json({ ...enabled, generation: 2 }))
    .mockResolvedValueOnce(json(enabled))
    .mockResolvedValueOnce(json({ ...enabled, generation: 2, digest: "b".repeat(64) }))
    .mockResolvedValueOnce(json({ ...enabled, generation: 3 }));
  const { listener, stop } = await setup();
  await vi.advanceTimersByTimeAsync(0);
  expect(listener).toHaveBeenLastCalledWith({ ...enabled, generation: 2 });
  for (const elapsed of [5_000, 5_000]) {
    await vi.advanceTimersByTimeAsync(elapsed);
    expect(listener).toHaveBeenLastCalledWith(failure);
  }
  await vi.advanceTimersByTimeAsync(5_000);
  expect(listener).toHaveBeenLastCalledWith({ ...enabled, generation: 3 });
  stop();
});

it("does not request invalid IDs or run without the session offer", async () => {
  const sdk = await connectShell(createFakeHost({ product: "alpha" }).bridge);
  const unsupported = await connectShell(
    createFakeHost({ product: "alpha", capabilities: [] }).bridge,
  );
  const listener = vi.fn<(decision: FeatureDecision) => void>();
  subscribeFeatureDecision(sdk, "../bad", listener)();
  subscribeFeatureDecision(unsupported, node, listener)();
  expect(listener.mock.calls).toEqual([[disabled], [disabled]]);
  expect(send).not.toHaveBeenCalled();
});

it("isolates report sink failures from decisions", async () => {
  send.mockResolvedValueOnce(json(enabled));
  const sdk = await connectShell(createFakeHost({ product: "alpha" }).bridge);
  const listener = vi.fn<(decision: FeatureDecision) => void>();
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  const stop = subscribeFeatureDecision(sdk, node, listener, {
    report: () => {
      throw new Error("Fixture report sink unavailable");
    },
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(listener).toHaveBeenLastCalledWith(enabled);
  expect(warning).toHaveBeenCalledOnce();
  warning.mockRestore();
  stop();
});
