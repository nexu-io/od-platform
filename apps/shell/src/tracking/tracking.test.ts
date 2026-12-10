import snapshot from "../../../../registry/tracking/motion-studio.jsonl?raw";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SHELL_LEGACY_KEYS } from "../storage/legacy-preferences.ts";
import { createPersistence } from "../storage/persistence.ts";
import { createTracking } from "./tracking.ts";

function setup(posthogProduct?: string) {
  const entries = new Map<string, string>();
  const persistence = createPersistence({
    legacyKeys: new Map([["shell", SHELL_LEGACY_KEYS]]),
    open: () => ({
      getItem: (key) => entries.get(key) ?? null,
      setItem: (key, value) => {
        entries.set(key, value);
      },
      removeItem: (key) => {
        entries.delete(key);
      },
    }),
  });
  const request = vi.fn<typeof fetch>(async (_url, init) =>
    Response.json(init?.method === "POST" ? { accepted: true } : { enabled: true }),
  );
  vi.stubGlobal("fetch", request);
  return {
    tracking: createTracking("/fixture", persistence.shell, posthogProduct),
    entries,
    request,
    bodies: () =>
      request.mock.calls.flatMap(([, init]) =>
        typeof init?.body === "string" ? [JSON.parse(init.body) as unknown] : [],
      ),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("shell tracking", () => {
  it("does not send other products to a product-owned PostHog receiver", async () => {
    const { tracking, bodies } = setup("openmotion");
    const event = { event: "session_start" };
    await expect(tracking.track("opengame", event)).resolves.toEqual({
      ok: true,
      data: { accepted: false },
    });
    await expect(tracking.track("openmotion", event)).resolves.toEqual({
      ok: true,
      data: { accepted: true },
    });
    await tracking.flush();
    expect(bodies()).toEqual([
      {
        device_id: expect.any(String),
        events: [expect.objectContaining(event)],
      },
    ]);
  });

  it("uses the unset consent default when the preference cannot be read", () => {
    const storage = createPersistence({
      open() {
        throw new Error("storage is blocked");
      },
    }).shell;
    expect(createTracking(undefined, storage).consent()).toBe(true);
  });

  it("drops queued events on consent withdrawal and persists the local choice", async () => {
    const { tracking, request, entries, bodies } = setup();
    await expect(tracking.track("fixture", { event: "session_start" })).resolves.toMatchObject({
      data: { accepted: true },
    });
    tracking.setConsent(false);
    expect(tracking.consent()).toBe(false);
    expect(entries.get("od.shell.v1.tracking-consent")).toBe("off");
    await expect(tracking.track("fixture", { event: "session_start" })).resolves.toEqual({
      ok: true,
      data: { accepted: false },
    });
    await tracking.flush();
    expect(request).toHaveBeenCalledOnce();

    tracking.setConsent(true);
    await tracking.track("fixture", { event: "session_start" });
    await tracking.flush();
    expect(bodies()).toEqual([
      {
        device_id: expect.any(String),
        events: [expect.objectContaining({ event: "session_start" })],
      },
    ]);
  });

  it("honors Do Not Track even if consent is granted", async () => {
    const { tracking, request } = setup();
    vi.stubGlobal("navigator", { doNotTrack: "1" });
    tracking.setConsent(true);
    await expect(tracking.track("fixture", { event: "session_start" })).resolves.toEqual({
      ok: true,
      data: { accepted: false },
    });
    await tracking.flush();
    expect(request).not.toHaveBeenCalled();
  });

  it("rotates the migrated device id and discards old user events on sign-out", async () => {
    const { tracking, entries, bodies } = setup();
    const legacy = "openmotion:tracking:device_id";
    const current = "od.shell.v1.device-id";
    entries.set(legacy, "registered-device");
    tracking.setIdentity("previous-user");
    await tracking.track("fixture", { event: "session_start" });
    expect(entries.get(current)).toBe("registered-device");
    tracking.setIdentity(null);
    const rotated = entries.get(current);
    expect(rotated).toMatch(/^[0-9a-f-]{36}$/);
    expect(entries.get(legacy)).toBe(rotated);
    await tracking.track("fixture", {
      event: "unhandled_error",
      properties: { error_name: "Error" },
    });
    await tracking.flush();
    expect(bodies()).toEqual([
      { device_id: rotated, events: [expect.objectContaining({ event: "unhandled_error" })] },
    ]);
  });

  it("does not enqueue when a call is cancelled while configuration loads", async () => {
    const { tracking, request, bodies } = setup();
    const config = Promise.withResolvers<Response>();
    request.mockReturnValueOnce(config.promise);
    const controller = new AbortController();
    const result = tracking.track("fixture", { event: "session_start" }, controller.signal);
    controller.abort();
    config.resolve(Response.json({ enabled: true }));
    await expect(result).resolves.toMatchObject({ error: { code: "ABORTED" } });
    await tracking.flush();
    expect(bodies()).toEqual([]);
  });
  it("loads product-only schema on demand and drops events cancelled or invalidated during the read", async () => {
    const { tracking, request, bodies } = setup();
    await tracking.track("fixture", { event: "session_start" });
    expect(request.mock.calls.some(([url]) => String(url).endsWith(".jsonl"))).toBe(false);
    await tracking.flush();
    request.mockClear();

    const asset = Promise.withResolvers<Response>();
    const requested = Promise.withResolvers<void>();
    request.mockImplementation(async (url, init) => {
      if (String(url).endsWith(".jsonl")) {
        requested.resolve();
        return asset.promise;
      }
      return Response.json(init?.method === "POST" ? { accepted: true } : { enabled: true });
    });
    const event = {
      event: "page_view",
      properties: {
        page_name: "explore",
        view_id: crypto.randomUUID(),
        embedded: false,
        has_project: false,
      },
    };
    tracking.setIdentity("previous-user");
    const controller = new AbortController();
    const cancelled = tracking.track("fixture", event, controller.signal);
    const previousIdentity = tracking.track("fixture", event);
    await requested.promise;
    controller.abort();
    tracking.setIdentity(null);
    asset.resolve(new Response(snapshot));
    await expect(cancelled).resolves.toMatchObject({ error: { code: "ABORTED" } });
    await expect(previousIdentity).resolves.toEqual({ ok: true, data: { accepted: false } });
    await tracking.flush();
    expect(bodies()).toEqual([]);
    await expect(tracking.track("fixture", event)).resolves.toEqual({
      ok: true,
      data: { accepted: true },
    });
    await tracking.flush();
    expect(bodies()).toHaveLength(1);
    expect(request.mock.calls.filter(([url]) => String(url).endsWith(".jsonl"))).toHaveLength(1);
  });
});
