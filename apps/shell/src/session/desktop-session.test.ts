// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import type { DesktopHost } from "../desktop/host.ts";
import { intent, persistence, setup, stubBroadcast, stubService } from "./session.fixture.ts";

function fixture() {
  let listener: ((payload: unknown) => void) | undefined;
  const invoke = vi.fn<DesktopHost["invoke"]>(async (_, method) =>
    method === "getLoginState" ? { status: "idle" } : { mode: "browser-handoff" },
  );
  const stop = vi.fn<() => void>();
  const desktop: DesktopHost = {
    hasMethod: () => true,
    invoke,
    subscribe(_cap, _event, callback) {
      listener = callback;
      return stop;
    },
  };
  stubBroadcast();
  const service = stubService();
  service.setAccount(null);
  const storage = persistence();
  const { session } = setup({ desktop, storage });
  const assign = vi.spyOn(location, "assign").mockImplementation(() => {});
  session.start();
  return {
    session,
    service,
    storage,
    invoke,
    stop,
    assign,
    emit: (payload: unknown) => listener?.(payload),
  };
}

it("starts one browser handoff and publishes only the cloud summary on completion", async () => {
  const f = fixture();
  try {
    await f.session.getAccount();
    expect(f.session.snapshot().account.state).toBe("signed-out");
    expect(f.service.request.mock.calls.some(([url]) => String(url).includes("one-tap"))).toBe(
      false,
    );
    expect(f.session.requestSignIn({ returnTo: "/alpha/editor" })).toBe(true);
    expect(f.session.requestSignIn()).toBe(false);
    expect(f.assign).not.toHaveBeenCalled();
    expect(f.invoke).toHaveBeenLastCalledWith("account", "startBrowserLogin", {
      returnPath: "/alpha/editor",
    });

    f.emit({ status: "pending" });
    f.service.setAccount({ authenticated: true, user: { id: "cloud-user" } });
    const completed = {
      status: "authenticated",
      completedAt: "now",
      user: { id: "not-cloud-user" },
    };
    f.emit(completed);
    f.emit(completed);
    await vi.waitFor(() => expect(f.session.snapshot().busy).toBe(false));
    expect(f.session.snapshot().account.user?.id).toBe("cloud-user");
    expect(
      f.service.request.mock.calls.filter(([url]) => String(url).includes("summary?refresh=true")),
    ).toHaveLength(1);
  } finally {
    f.session.dispose();
    expect(f.stop).toHaveBeenCalledTimes(1);
  }
});

it.each(["canceled", "error"])(
  "clears handoff busy state on %s and preserves the draft",
  async (status) => {
    const f = fixture();
    try {
      await f.session.getAccount();
      expect(f.session.requestSignIn({ intent })).toBe(true);
      f.emit({ status });
      expect(f.session.snapshot().busy).toBe(false);
      expect(f.storage.get("auth.login-pending", "session")).toBeNull();
      expect(f.session.intents.read()?.intent?.data).toMatchObject({ autoResume: false });
      expect(f.session.requestSignIn()).toBe(true);
    } finally {
      f.session.dispose();
    }
  },
);

it("does not trust authenticated status if the account service is still signed out", async () => {
  const f = fixture();
  try {
    await f.session.getAccount();
    f.session.requestSignIn();
    f.emit({ status: "authenticated", completedAt: "now", user: { id: "not-cloud-user" } });
    await vi.waitFor(() => expect(f.session.snapshot().busy).toBe(false));
    expect(f.session.snapshot().account.state).toBe("signed-out");
  } finally {
    f.session.dispose();
  }
});

it("keeps a newer native login busy while an older cloud summary finishes", async () => {
  const f = fixture();
  try {
    await f.session.getAccount();
    f.session.requestSignIn();
    const oldSummary = Promise.withResolvers<Response>();
    const original = f.service.request.getMockImplementation()!;
    f.service.request.mockImplementation((input, init) =>
      String(input).includes("summary?refresh=true") ? oldSummary.promise : original(input, init),
    );
    f.emit({ status: "authenticated", completedAt: "attempt-1" });
    const oldRead = f.session.getAccount();
    f.emit({ status: "pending" });
    oldSummary.resolve(Response.json({}, { status: 401 }));
    await oldRead;
    expect(f.session.snapshot().busy).toBe(true);
    expect(f.session.snapshot().message).toBe("");
    expect(f.session.requestSignIn()).toBe(false);
    f.emit({ status: "canceled" });
    expect(f.session.snapshot().busy).toBe(false);
  } finally {
    f.session.dispose();
  }
});

it("refreshes on an authenticated event without a completion timestamp and ignores duplicates", async () => {
  const f = fixture();
  try {
    await f.session.getAccount();
    f.service.setAccount({ authenticated: true, user: { id: "cloud-user" } });
    f.emit({ status: "authenticated" });
    f.emit({ status: "authenticated" });
    await vi.waitFor(() => expect(f.session.snapshot().account.user?.id).toBe("cloud-user"));
    expect(
      f.service.request.mock.calls.filter(([url]) => String(url).includes("summary?refresh=true")),
    ).toHaveLength(1);
  } finally {
    f.session.dispose();
  }
});
