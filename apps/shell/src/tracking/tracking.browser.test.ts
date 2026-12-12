// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { installHistoryCoordinator } from "../routing/history.ts";
import { createShell } from "../shell.ts";
import { createPersistence } from "../storage/persistence.ts";
import { installShellTelemetry } from "./shell-events.ts";
import { createTracking } from "./tracking.ts";

const tracertConsentKey = "tracert:v1:10:test:default:consent";
const deviceKey = "od.shell.v1.device-id";
const event = { event: "unhandled_error", properties: { error_name: "TypeError" } };

function nonShellConsentKeys(keys: Iterable<string>) {
  return [...keys].filter((key) => !key.startsWith("od.shell.v1.") && key.includes("consent"));
}

function setup(posthogEnabled: boolean, posthogProduct?: string, allowlistEnabled = false) {
  const entries = new Map<string, string>();
  const storage = {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: vi.fn<(key: string, value: string) => void>((key, value) => {
      entries.set(key, value);
    }),
    removeItem: (key: string) => {
      entries.delete(key);
    },
  };
  vi.stubGlobal("localStorage", storage);
  const batches: unknown[] = [];
  const collected: unknown[] = [];
  let collectorStatus = 200;
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (url, init) => {
      if (init?.method !== "POST") {
        return Response.json({
          enabled: true,
          posthogEnabled,
          allowlistEnabled,
          tracert: { spmA: 10, endpoint: "/fixture/collect", environment: "test" },
        });
      }
      const body = JSON.parse(String(init.body)) as { batch: { id: string }[] };
      if (String(url).endsWith("/collect")) {
        if (collectorStatus !== 200) return new Response(null, { status: collectorStatus });
        collected.push(...body.batch);
        return Response.json({
          schema_version: 1,
          request_id: "fixture",
          results: body.batch.map(({ id }, index) => ({ id, index, status: "accepted" })),
        });
      }
      batches.push(body);
      return Response.json({ accepted: true });
    }),
  );
  const persistence = createPersistence({ open: () => storage, dualWrite: false });
  const openTracking = () => createTracking("/fixture", persistence.shell, posthogProduct);
  return {
    tracking: openTracking(),
    openTracking,
    entries,
    storage,
    batches,
    collected,
    setCollectorStatus: (status: number) => {
      collectorStatus = status;
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("keeps the Game Tracert product without sending its event to Motion PostHog", async () => {
  const { tracking, collected, batches } = setup(true, "openmotion", true);
  try {
    const game = { event: "game_round_started", entrypoint: "game_lobby" };
    await expect(tracking.track("openmotion", game)).resolves.toEqual({
      ok: true,
      data: { accepted: false },
    });
    for (const [product, payload] of [
      ["opengame", game],
      ["openmotion", event],
    ] as const) {
      await expect(tracking.track(product, payload)).resolves.toEqual({
        ok: true,
        data: { accepted: true },
      });
    }
    await tracking.flush();
    expect(collected).toEqual([
      expect.objectContaining({
        event: game.event,
        properties: expect.objectContaining({ product: "opengame", entrypoint: game.entrypoint }),
      }),
      expect.objectContaining({
        event: event.event,
        properties: expect.objectContaining({ product: "openmotion", entrypoint: "studio" }),
      }),
    ]);
    expect(batches).toEqual([
      {
        device_id: expect.any(String),
        events: [
          expect.objectContaining({
            event: event.event,
            event_id: (collected[1] as { id: string }).id,
          }),
        ],
      },
    ]);
  } finally {
    tracking.setConsent(false);
  }
});

it("B5 restores Tracert delivery after consent is granted again", async () => {
  const { tracking, entries, storage, collected } = setup(false);
  try {
    await expect(tracking.track("fixture", { event: "session_start" })).resolves.toEqual({
      ok: true,
      data: { accepted: true },
    });
    const firstVisitKeys = nonShellConsentKeys(entries.keys());
    tracking.setConsent(false);
    entries.set(tracertConsentKey, "denied");
    tracking.setConsent(true);

    const receipt = await tracking.track("fixture", event);
    await tracking.flush();
    expect(receipt).toEqual({ ok: true, data: { accepted: true } });
    expect(collected).toEqual([expect.objectContaining({ event: event.event })]);
    const restoredKeys = nonShellConsentKeys(entries.keys());
    tracking.setConsent(false);
    expect.soft(firstVisitKeys).toEqual([]);
    expect.soft(restoredKeys).toEqual([]);
    expect.soft(nonShellConsentKeys(entries.keys())).toEqual([]);
    expect(nonShellConsentKeys(storage.setItem.mock.calls.map(([key]) => key))).toEqual([]);
  } finally {
    tracking.setConsent(false);
  }
});

it("links anonymous Tracert events to the signed-in user with the browser device id", async () => {
  const { tracking, entries, batches, collected } = setup(true);
  entries.set(deviceKey, "anonymous-device");
  try {
    await tracking.track("fixture", { event: "session_start" });
    await tracking.flush();
    tracking.setIdentity("user-1");
    await tracking.track("fixture", event);
    await tracking.track("fixture", event);
    await tracking.flush();

    const anonymous = { anonymous_id: "anonymous-device", device_id: "anonymous-device" };
    const guest = { ...anonymous, user_id: null };
    const signedIn = { ...anonymous, user_id: "user-1" };
    const signedInEvent = expect.objectContaining({
      event: event.event,
      identity: expect.objectContaining(signedIn),
    });
    expect(collected).toEqual([
      expect.objectContaining({ event: "session_start", identity: expect.objectContaining(guest) }),
      expect.objectContaining({
        type: "identify",
        identity: expect.objectContaining(signedIn),
        previous_identity: expect.objectContaining(guest),
      }),
      signedInEvent,
      signedInEvent,
    ]);
    expect(batches).toEqual([
      {
        device_id: "anonymous-device",
        events: [expect.objectContaining({ event: "session_start" })],
      },
      {
        device_id: "anonymous-device",
        events: [expect.objectContaining(event), expect.objectContaining(event)],
      },
    ]);
  } finally {
    tracking.setConsent(false);
  }
});

it("does not link a shared browser device to a second user after opening a new page", async () => {
  const { tracking, openTracking, entries, collected } = setup(false);
  entries.set(deviceKey, "first-device");
  tracking.setIdentity("user-1");
  await tracking.track("fixture", event);
  await tracking.flush();
  tracking.setIdentity(null, "peer");

  const fresh = openTracking();
  try {
    fresh.setIdentity("user-2");
    await fresh.track("fixture", event);
    await fresh.flush();
    fresh.expireIdentity();
    const nextDevice = fresh.getDeviceId();
    expect(nextDevice).not.toBe("first-device");
    fresh.setIdentity("user-2");
    await fresh.track("fixture", event);
    await fresh.flush();

    const links = collected.filter((item) => (item as { type: string }).type === "identify");
    expect(links).toEqual([
      expect.objectContaining({
        identity: expect.objectContaining({ user_id: "user-1", device_id: "first-device" }),
        previous_identity: expect.objectContaining({ anonymous_id: "first-device" }),
      }),
      expect.objectContaining({
        identity: expect.objectContaining({ user_id: "user-2", device_id: nextDevice }),
        previous_identity: expect.objectContaining({ anonymous_id: nextDevice }),
      }),
    ]);
  } finally {
    fresh.setConsent(false);
  }
});

it("retries an unconfirmed link for the same account after reload", async () => {
  const { tracking, openTracking, entries, collected, setCollectorStatus } = setup(false);
  entries.set(deviceKey, "anonymous-device");
  setCollectorStatus(503);
  tracking.setIdentity("user-1");
  await tracking.track("fixture", event);
  expect(collected).toEqual([]);
  tracking.setIdentity(null, "peer");

  setCollectorStatus(200);
  const retry = openTracking();
  retry.setIdentity("user-1");
  await retry.track("fixture", event);
  await retry.flush();
  retry.setIdentity(null, "peer");

  const reloaded = openTracking();
  try {
    reloaded.setIdentity("user-1");
    await reloaded.track("fixture", event);
    await reloaded.flush();
    expect(collected.filter((item) => (item as { type: string }).type === "identify")).toEqual([
      expect.objectContaining({
        identity: expect.objectContaining({ user_id: "user-1", device_id: "anonymous-device" }),
      }),
    ]);
  } finally {
    reloaded.setConsent(false);
  }
});

it("reserves room to link the first signed-in user when guest tracking fills the queue", async () => {
  const { tracking, openTracking, entries, collected } = setup(false);
  entries.set(deviceKey, "anonymous-device");
  let active = tracking;
  try {
    const guest = { event: "session_start" };
    const attempts = await Promise.all(
      Array.from({ length: 64 }, () => tracking.track("fixture", guest)),
    );
    expect(attempts.at(-1)).toMatchObject({ error: { code: "BUSY" } });

    tracking.setIdentity("user-1");
    await expect(tracking.track("fixture", event)).resolves.toMatchObject({
      error: { code: "BUSY" },
    });
    await tracking.flush();
    tracking.setIdentity(null, "peer");
    active = openTracking();
    active.setIdentity("user-1");
    await active.track("fixture", event);
    await active.flush();

    const anonymous = { anonymous_id: "anonymous-device", device_id: "anonymous-device" };
    expect(collected.slice(63)).toEqual([
      expect.objectContaining({
        type: "identify",
        identity: expect.objectContaining({ ...anonymous, user_id: "user-1" }),
        previous_identity: expect.objectContaining({ ...anonymous, user_id: null }),
      }),
      expect.objectContaining({
        event: event.event,
        identity: expect.objectContaining({ ...anonymous, user_id: "user-1" }),
      }),
    ]);
  } finally {
    active.setConsent(false);
  }
});

it("C7 discards the old user queue and sends both transports the rotated device id", async () => {
  const { tracking, entries, storage, batches, collected } = setup(true);
  entries.set(deviceKey, "signed-in-device");
  try {
    tracking.setIdentity("user-1");
    const signedInEvent = { event: "session_start" };
    await tracking.track("fixture", signedInEvent);
    await tracking.flush();
    await tracking.track("fixture", signedInEvent);
    storage.setItem.mockClear();
    tracking.setIdentity(null);
    const writesOnSignOut = storage.setItem.mock.calls.slice();
    const rotated = entries.get(deviceKey);
    expect(rotated).toMatch(/^[0-9a-f-]{36}$/);

    await tracking.track("fixture", event);
    await tracking.flush();
    expect(batches).toEqual([
      { device_id: "signed-in-device", events: [expect.objectContaining(signedInEvent)] },
      { device_id: rotated, events: [expect.objectContaining(event)] },
    ]);
    expect(collected).toEqual([
      expect.objectContaining({
        type: "identify",
        identity: expect.objectContaining({ device_id: "signed-in-device", user_id: "user-1" }),
      }),
      expect.objectContaining({
        event: signedInEvent.event,
        identity: expect.objectContaining({ device_id: "signed-in-device", user_id: "user-1" }),
      }),
      expect.objectContaining({
        event: event.event,
        identity: expect.objectContaining({ device_id: rotated, anonymous_id: rotated }),
      }),
    ]);
    expect(writesOnSignOut).toEqual([[deviceKey, rotated]]);
    expect(nonShellConsentKeys(entries.keys())).toEqual([]);
  } finally {
    tracking.setConsent(false);
  }
});

it("D4 reports a string rejection when MediaError is unavailable", () => {
  const history = installHistoryCoordinator(window);
  try {
    const shell = createShell({
      registry: { products: [] },
      loaders: [],
      history,
      languages: ["en"],
      ask: () => true,
      setDocumentTitle() {},
      defaultTitle: "Shell",
    });
    const trackShell = vi.spyOn(shell, "trackShell");
    installShellTelemetry(shell);
    const rejection = Object.assign(new Event("unhandledrejection", { bubbles: true }), {
      reason: "plain string",
    });
    const target = document.body.appendChild(document.createElement("div"));
    try {
      expect(() => target.dispatchEvent(rejection)).not.toThrow();
    } finally {
      target.remove();
    }
    expect(trackShell).toHaveBeenCalledWith({
      event: "unhandled_promise_rejection",
      properties: { error_name: "NonError" },
    });
  } finally {
    history.dispose();
  }
});
