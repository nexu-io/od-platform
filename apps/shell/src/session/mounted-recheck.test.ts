// @vitest-environment happy-dom
import { expect, it, onTestFinished, vi } from "vitest";
import { motionMount } from "../../../../registry/shell-mount.ts";
import { browserStorage, createPersistence } from "../storage/persistence.ts";
import { createTracking } from "../tracking/tracking.ts";
import { setupBroadcastBus, signedInPayload } from "./session-browser.fixture.ts";
import { createSession } from "./session.ts";
import { changeKey, optOut } from "./startup-session.ts";

async function editor(href = () => "/motion/editor/42") {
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
    href,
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
  function emit(event: Event) {
    const listener = listen.mock.calls.find(([name]) => name === event.type)?.[1];
    if (typeof listener !== "function") throw new Error("Missing " + event.type);
    listener(event);
  }
  function notify(
    key: string,
    newValue: string | null = JSON.stringify({ revision: crypto.randomUUID(), signedOut: false }),
  ) {
    const local = browserStorage("local");
    if (newValue === null) local.removeItem(key);
    else local.setItem(key, newValue);
    emit(new StorageEvent("storage", { key, newValue }));
  }
  return { session, send, confirmed, binding, changed, notify, stop, bus, storage, emit };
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

it.each(["retry", "focus", "peer"])(
  "forces a fresh summary after a failed probe on %s",
  async (trigger) => {
    const { session, send, notify, emit } = await editor();
    vi.useFakeTimers();
    send.mockResolvedValueOnce(new Response(null, { status: 503 }));
    if (trigger === "peer") notify(changeKey);
    else await session.reportAuthFailure(unavailable);
    await session.getAccount();
    if (trigger === "focus") emit(new Event("focus"));
    else await vi.advanceTimersByTimeAsync(1000);
    await session.getAccount();
    expect(send.mock.calls[2]?.[0]).toContain("account/summary?refresh=true");
  },
);

it.each(["logout", "generation", "stamp"])(
  "locks on focus after missing a peer %s followed by login",
  async (cause) => {
    const { session, storage, send, emit } = await editor();
    const stamp = cause === "generation" ? "0" : "42";
    if (cause !== "logout")
      storage.set(
        "auth.intent-generation",
        JSON.stringify({ revision: "rotated", before: "0", after: "42" }),
      );
    if (cause === "stamp") {
      await session.getAccount(true);
      send.mockClear();
    }
    if (stamp !== "0") storage.set("auth.logout-sync", stamp);
    storage.set(
      "auth.sync",
      JSON.stringify({ type: "login", revision: "replacement", at: 43, logoutStamp: stamp }),
    );
    browserStorage("local").setItem(
      changeKey,
      JSON.stringify({ revision: "replacement", signedOut: false }),
    );
    send.mockResolvedValueOnce(new Response(null, { status: 503 }));
    emit(new Event("focus"));
    expect(session.snapshot()).toMatchObject({ loading: true, pair: undefined });
    await session.getAccount();
    expect(session.snapshot().pair).toBe("unavailable");
  },
);

it.each(["session", "summary", "revision", "opt-out"])(
  "locks immediately when the %s boundary changes mid-probe",
  async (source) => {
    const { session, storage, send, confirmed } = await editor();
    const probe = Promise.withResolvers<Response>();
    if (source === "summary") send.mockImplementationOnce(matched);
    send.mockImplementationOnce(() => probe.promise);
    await session.reportAuthFailure(unavailable);
    const pending = session.getAccount();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(source === "summary" ? 3 : 1));
    if (source === "revision")
      browserStorage("local").setItem(
        changeKey,
        JSON.stringify({ revision: "signed-out", signedOut: true }),
      );
    else if (source === "opt-out") browserStorage("local").setItem(optOut, "1");
    else storage.set("auth.logout-sync", "42");
    send.mockResolvedValueOnce(new Response(null, { status: 503 }));
    probe.resolve(source === "summary" ? Response.json(signedInPayload()) : await matched());
    expect((await pending).state).toBe("unavailable");
    expect(session.snapshot().pair).not.toBe("matched");
    expect(confirmed).not.toHaveBeenCalled();
    await session.getAccount();
    expect(session.snapshot().pair).toBe("unavailable");
  },
);

it("checks for missed logout before a delayed retry", async () => {
  const { session, storage, send } = await editor();
  vi.useFakeTimers();
  send.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await session.reportAuthFailure(unavailable);
  await session.getAccount();
  storage.set("auth.logout-sync", "42");
  const probe = Promise.withResolvers<Response>();
  send.mockImplementationOnce(() => probe.promise);
  await vi.advanceTimersByTimeAsync(1000);
  expect(session.snapshot()).toMatchObject({ loading: true, pair: undefined });
  probe.resolve(Response.json({ state: "game_signed_out" }));
  await session.getAccount();
});

it.each([
  "{",
  "{}",
  '{"signedOut":false}',
  '{"revision":"r"}',
  '{"revision":"","signedOut":false}',
  '{"revision":"  ","signedOut":false}',
  null,
])("locks on an untrusted account revision %s", async (value) => {
  const { session, notify } = await editor();
  notify(changeKey);
  await session.getAccount();
  notify(changeKey, value);
  expect(session.snapshot()).toMatchObject({ loading: true, pair: undefined });
  await session.getAccount();
});

it("rechecks an opt-in in place and locks immediately on opt-out", async () => {
  const { session, notify, changed, send } = await editor();
  notify(optOut, null);
  expect(changed).not.toHaveBeenCalled();
  await session.getAccount();
  expect(send).toHaveBeenCalledTimes(3);
  notify(optOut, "1");
  expect(session.snapshot()).toMatchObject({ loading: true, pair: undefined });
  await session.getAccount();
});

it.each([
  [401, "game_signed_out"],
  [401, "motion_signed_out"],
  [403, "project_unavailable"],
  [404, "project_unavailable"],
  [410, "project_unavailable"],
] as const)("retires the paused editor after preview HTTP %i (%s)", async (status, state) => {
  const { session, send, confirmed } = await editor();
  send
    .mockImplementationOnce(matched)
    .mockResolvedValueOnce(Response.json(signedInPayload()))
    .mockResolvedValueOnce(Response.json({ state }, { status }));
  await session.reportAuthFailure(unavailable);
  const account = await session.getAccount();
  expect(session.snapshot().pair).toBe(state);
  expect(account.state).toBe(status === 401 ? "signed-out" : "signed-in");
  expect(confirmed).not.toHaveBeenCalled();
});

it("honors host sign-out while checking the new project after navigation", async () => {
  let href = "/motion/editor/42";
  const { session, send } = await editor(() => href);
  send
    .mockImplementationOnce(matched)
    .mockResolvedValueOnce(Response.json(signedInPayload()))
    .mockImplementationOnce(async () => {
      href = "/motion/editor/43";
      return Response.json({ ok: true, projectId: "42" });
    })
    .mockResolvedValueOnce(Response.json({ state: "game_signed_out" }, { status: 401 }));
  await session.reportAuthFailure(unavailable);
  await session.getAccount();
  expect(session.snapshot()).toMatchObject({
    pair: "game_signed_out",
    account: { state: "signed-out" },
  });
});

it("shares a forced check for simultaneous reports but restarts on a new revision", async () => {
  const { session, send, notify, confirmed } = await editor();
  const probe = Promise.withResolvers<Response>();
  send.mockImplementationOnce(() => probe.promise);
  await Promise.all([
    session.reportAuthFailure(unavailable),
    session.reportAuthFailure(unavailable),
  ]);
  expect(send).toHaveBeenCalledOnce();
  notify(changeKey);
  expect(send.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  probe.resolve(await matched());
  await session.getAccount();
  expect(confirmed).toHaveBeenCalledOnce();
});

it.each(["dispose", "invalidate", "signOut"])(
  "caps backoff at 30s and clears retries on %s",
  async (action) => {
    const { session, send } = await editor();
    vi.useFakeTimers();
    send.mockImplementation(async () => new Response(null, { status: 503 }));
    await session.reportAuthFailure(unavailable);
    await session.getAccount();
    for (const delay of [1, 2, 4, 8, 16, 30, 30]) {
      const calls = send.mock.calls.length;
      await vi.advanceTimersByTimeAsync(delay * 1000 - 1);
      expect(send).toHaveBeenCalledTimes(calls);
      await vi.advanceTimersByTimeAsync(1);
      expect(send).toHaveBeenCalledTimes(calls + 1);
    }
    if (action === "dispose") session.dispose();
    else if (action === "invalidate") await session.reportAuthFailure({ status: 401 });
    else await session.signOut();
    expect(vi.getTimerCount()).toBe(0);
    const count = send.mock.calls.length;
    await vi.advanceTimersByTimeAsync(31000);
    expect(send).toHaveBeenCalledTimes(count);
  },
);

it("ignores a late result after session disposal", async () => {
  const { session, send, confirmed, changed } = await editor();
  const probe = Promise.withResolvers<Response>();
  send.mockImplementationOnce(() => probe.promise);
  await session.reportAuthFailure(unavailable);
  const pending = session.getAccount();
  session.dispose();
  probe.resolve(await matched());
  await pending;
  expect(send).toHaveBeenCalledOnce();
  expect(confirmed).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
});

it("does not confirm a new pause with a forced read started before the failure", async () => {
  const { session, send, confirmed } = await editor();
  const old = Promise.withResolvers<Response>();
  send
    .mockImplementationOnce(() => old.promise)
    .mockResolvedValueOnce(Response.json({ state: "game_signed_out" }));
  const pending = session.getAccount(true);
  await session.reportAuthFailure(unavailable);
  expect(send.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  old.resolve(await matched());
  await pending;
  await session.getAccount();
  expect(session.snapshot().pair).toBe("game_signed_out");
  expect(confirmed).not.toHaveBeenCalled();
});
