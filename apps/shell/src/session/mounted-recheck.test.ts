// @vitest-environment happy-dom
import { expect, it, onTestFinished, vi } from "vitest";
import { motionMount } from "../../../../registry/shell-mount.ts";
import { browserStorage, createPersistence } from "../storage/persistence.ts";
import { createTracking } from "../tracking/tracking.ts";
import { setupBroadcastBus, signedInPayload } from "./session-browser.fixture.ts";
import { createSession } from "./session.ts";
import { changeKey } from "./startup-session.ts";

async function editor() {
  browserStorage("local").clear();
  browserStorage("session").clear();
  const bus = setupBroadcastBus();
  const storage = createPersistence().shell;
  const product = "/fixture-service";
  const send = vi.fn<typeof fetch>(async (url) => {
    if (String(url).includes("account/summary")) return Response.json(signedInPayload());
    if (String(url).includes("preview/open")) return Response.json({ ok: true, projectId: "42" });
    return Response.json({ state: "matched" });
  });
  vi.stubGlobal("fetch", send);
  const session = createSession({
    mount: { ...motionMount, exitOrigin: location.origin, serviceBase: motionMount.servicePrefix },
    product,
    auth: "/motion/_svc/auth",
    pricing: undefined,
    locale: "en",
    storage,
    tracking: createTracking(product, storage),
    trackingProduct: () => "motion",
    track: async () => undefined,
    href: () => "/motion/editor/42",
    accountChanged() {},
  });
  onTestFinished(() => session.dispose());
  const listen = vi.spyOn(window, "addEventListener");
  session.start();
  await session.getAccount();
  const binding = session.bindRecheck!();
  const confirmed = vi.fn<() => void>();
  const stop = binding.context.onSessionConfirmed(confirmed);
  const changed = vi.fn<() => void>();
  session.subscribe(changed);
  send.mockClear();
  function notify(key: string) {
    browserStorage("local").setItem(
      key,
      JSON.stringify({ revision: crypto.randomUUID(), signedOut: false }),
    );
    const listener = listen.mock.calls.find(([event]) => event === "storage")?.[1];
    if (typeof listener !== "function") throw new Error("Missing storage listener");
    listener(new StorageEvent("storage", { key }));
  }
  return { session, send, confirmed, binding, changed, notify, stop, bus };
}

const unavailable = { status: 503, code: "unavailable" };
const matched = async () => Response.json({ state: "matched" });

it("leaves a paused editor mounted until the same session and project are verified", async () => {
  const { session, send, confirmed, changed } = await editor();
  const project = Promise.withResolvers<Response>();
  send
    .mockImplementationOnce(matched)
    .mockResolvedValueOnce(Response.json(signedInPayload()))
    .mockImplementationOnce(() => project.promise);
  expect(await session.reportAuthFailure(unavailable)).toEqual({
    handled: true,
    kind: "auth_unavailable",
  });
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
  expect(confirmed).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
  project.resolve(Response.json({ ok: true, projectId: "42" }));
  await session.getAccount();
  expect(confirmed).toHaveBeenCalledOnce();
  expect(changed).not.toHaveBeenCalled();
});

it("retries an inconclusive probe without resuming reads or replacing the frame", async () => {
  const { session, send, confirmed, changed } = await editor();
  vi.useFakeTimers();
  send.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await session.reportAuthFailure(unavailable);
  await session.getAccount();
  expect(changed).not.toHaveBeenCalled();
  expect(confirmed).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  await session.getAccount();
  expect(confirmed).toHaveBeenCalledOnce();
});

it.each(["summary", "project"])("honors a mismatch during the %s check", async (source) => {
  const { session, send, confirmed } = await editor();
  send.mockImplementationOnce(matched);
  if (source === "project") send.mockResolvedValueOnce(Response.json(signedInPayload()));
  send.mockResolvedValueOnce(Response.json({ state: "account_mismatch" }, { status: 403 }));
  await session.reportAuthFailure(unavailable);
  await session.getAccount();
  expect(session.snapshot().pair).toBe("account_mismatch");
  expect(confirmed).not.toHaveBeenCalled();
});

it("does not restore the previous owner when the new owner's project check is offline", async () => {
  const { session, send, confirmed } = await editor();
  send
    .mockImplementationOnce(matched)
    .mockResolvedValueOnce(Response.json(signedInPayload({ user: { id: "other" } })))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  await session.reportAuthFailure(unavailable);
  await session.getAccount();
  expect(session.snapshot().pair).toBe("unavailable");
  expect(confirmed).not.toHaveBeenCalled();
});

it.each(["game_signed_out", "account_mismatch", "workspace_mismatch"])(
  "retires a paused editor on %s",
  async (state) => {
    const { session, send, confirmed } = await editor();
    send.mockResolvedValueOnce(Response.json({ state }));
    await session.reportAuthFailure(unavailable);
    await session.getAccount();
    expect(session.snapshot().pair).toBe(state);
    expect(confirmed).not.toHaveBeenCalled();
  },
);

it.each(["503", "storage", "broadcast"])(
  "publishes a new owner after %s without resuming the old one",
  async (trigger) => {
    const { session, send, confirmed, notify, bus } = await editor();
    for (const override of [
      { user: { id: "new" } },
      { user: { id: "new" }, activeWorkspace: { id: "other", role: "owner", name: "Other" } },
    ]) {
      send
        .mockImplementationOnce(matched)
        .mockResolvedValueOnce(Response.json(signedInPayload(override)));
      if (trigger === "503") await session.reportAuthFailure(unavailable);
      else if (trigger === "storage") notify(changeKey);
      else bus.sendRaw({ type: "workspace", revision: crypto.randomUUID(), at: Date.now() });
      const account = await session.getAccount();
      expect(account.user?.id).toBe("new");
      expect(account.workspace?.id).toBe(override.activeWorkspace?.id ?? "personal");
      expect(confirmed).not.toHaveBeenCalled();
    }
  },
);

it("ignores preferences and verifies a settings tab's account revision in place", async () => {
  const { session, send, notify, changed } = await editor();
  notify("motion.studio.locale");
  notify("hf-studio-ui-preferences");
  expect(send).not.toHaveBeenCalled();
  notify(changeKey);
  expect(changed).not.toHaveBeenCalled();
  await session.getAccount();
  expect(send).toHaveBeenCalledTimes(3);
  expect(session.snapshot()).toMatchObject({ pair: "matched", loading: false });
});

it.each([401, 403, 503])(
  "keeps immediate invalidation for HTTP %i without an eligible recovery",
  async (status) => {
    const { session, stop, confirmed } = await editor();
    if (status === 503) stop();
    await session.reportAuthFailure({ status, code: "workspace_mismatch" });
    expect(session.snapshot()).toMatchObject({ loading: true, pair: undefined });
    await session.getAccount();
    expect(confirmed).not.toHaveBeenCalled();
  },
);

it("does not deliver a stale confirmation to a later mount", async () => {
  const { session, send, confirmed, binding } = await editor();
  const probe = Promise.withResolvers<Response>();
  send.mockImplementationOnce(() => probe.promise);
  await session.reportAuthFailure(unavailable);
  binding.dispose();
  const next = vi.fn<() => void>();
  session.bindRecheck!().context.onSessionConfirmed(next);
  probe.resolve(Response.json({ state: "matched" }));
  await session.getAccount();
  expect(next).not.toHaveBeenCalled();
  expect(confirmed).not.toHaveBeenCalled();
});
