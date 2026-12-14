// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { auth, noTrack, persistence, setup, stubService } from "../session/session.fixture.ts";
import { sessionUnavailableMessage as notice } from "../session/session.ts";
import { SessionControls } from "./SessionControls.tsx";

const mocks = vi.hoisted(() => ({ session: undefined as unknown }));

vi.mock("./context.ts", () => ({
  useShell: () => ({ session: mocks.session }),
  useShellLanguage: () => ({ t: (key: string) => key }),
}));

type Service = ReturnType<typeof stubService>;

const summaryCalls = (service: Service) =>
  service.request.mock.calls.filter(([input]) => String(input).endsWith("/account/summary")).length;

function hangSummary(service: Service) {
  const answer = service.request.getMockImplementation()!;
  service.request.mockImplementation((input, init) => {
    if (!String(input).endsWith("/account/summary")) return answer(input, init);
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    });
  });
  return () => service.request.mockImplementation(answer);
}

async function mount(
  account: Parameters<Service["setAccount"]>[0],
  prepare?: (service: Service) => void,
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const service = stubService();
  service.setAccount(account);
  prepare?.(service);
  const storage = persistence();
  storage.set("auth.silent-opt-out", "1");
  const { session } = setup({ storage, track: noTrack });
  mocks.session = session;
  const loaded = session.getAccount();
  if (!prepare) await loaded;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<SessionControls />));
  const button = (name: string) =>
    [...container.querySelectorAll("button")].find((item) => item.textContent === name);
  return {
    container,
    service,
    session,
    button,
    statuses: () => [...container.querySelectorAll('[role="status"]')].map((n) => n.textContent),
    async cleanup() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

it("keeps the sign-in entry and shows a retryable notice when the session service fails", async () => {
  const assign = vi.spyOn(location, "assign").mockImplementation(() => {});
  const view = await mount(undefined);
  try {
    expect(view.session.snapshot().account.state).toBe("unavailable");
    expect(view.statuses()).toEqual([notice]);
    expect(view.button("Retry")?.disabled).toBe(false);

    await act(async () => view.button("Sign in")?.click());
    expect(assign).toHaveBeenCalledOnce();

    await act(async () => view.button("Retry")?.click());
    expect(view.session.snapshot().account.state).toBe("unavailable");
    expect(view.statuses()).toEqual([notice]);
    expect(view.button("Sign in")).toBeDefined();

    view.service.setAccount({ authenticated: true, user: { id: "user-a" } });
    await act(async () => view.button("Retry")?.click());
    expect(view.session.snapshot().account.state).toBe("signed-in");
    expect(view.statuses()).toEqual([]);
    expect(view.button("Retry")).toBeUndefined();
    expect(view.button("Sign out")).toBeDefined();
  } finally {
    await view.cleanup();
  }
});

it("shows no service notice to an anonymous visitor", async () => {
  const view = await mount(null);
  try {
    expect(view.session.snapshot().account.state).toBe("signed-out");
    expect(view.button("Sign in")).toBeDefined();
    expect(view.button("Retry")).toBeUndefined();
    expect(view.statuses()).toEqual([]);
  } finally {
    await view.cleanup();
  }
});

it("leaves loading for the notice when the summary request times out", async () => {
  const timers: AbortController[] = [];
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
    const timer = new AbortController();
    timers.push(timer);
    return timer.signal;
  });
  const view = await mount(undefined, hangSummary);
  try {
    expect(view.session.snapshot().loading).toBe(true);
    expect(view.container.childElementCount).toBe(0);

    await act(async () => {
      for (const timer of timers) timer.abort(new DOMException("timed out", "TimeoutError"));
      await view.session.getAccount();
    });
    expect(view.session.snapshot()).toMatchObject({
      loading: false,
      account: { state: "unavailable" },
    });
    expect(view.statuses()).toEqual([notice]);
    expect(view.button("Sign in")?.disabled).toBe(false);
  } finally {
    await view.cleanup();
  }
});

it("leaves loading for the notice when the network is down", async () => {
  const view = await mount(undefined, (service) => {
    service.request.mockRejectedValue(new TypeError("offline"));
  });
  try {
    await act(async () => {
      await view.session.getAccount();
    });
    expect(view.session.snapshot().account.state).toBe("unavailable");
    expect(view.statuses()).toEqual([notice]);
    expect(view.button("Sign in")).toBeDefined();
  } finally {
    await view.cleanup();
  }
});

it("sends one request for repeated retries and keeps sign-in usable meanwhile", async () => {
  const assign = vi.spyOn(location, "assign").mockImplementation(() => {});
  const view = await mount(undefined);
  try {
    const before = summaryCalls(view.service);
    const answer = hangSummary(view.service);
    const retry = view.button("Retry")!;
    await act(async () => retry.click());
    expect(retry.disabled).toBe(true);
    await act(async () => retry.click());
    expect(summaryCalls(view.service)).toBe(before + 1);
    expect(view.button("Sign in")?.disabled).toBe(false);

    answer();
    await act(async () => view.button("Sign in")?.click());
    expect(assign).toHaveBeenCalledOnce();
    expect(String(assign.mock.calls[0]?.[0])).toContain(`${auth}/login?`);
    expect(view.button("Retry")?.disabled).toBe(false);
    expect(view.statuses()).toEqual([notice]);
  } finally {
    await view.cleanup();
  }
});

it("announces one status when a sign-in failure arrives while the service is down", async () => {
  const view = await mount(undefined);
  try {
    await act(async () => {
      await view.session.reportAuthFailure({ status: 503, code: "auth_unavailable" });
    });
    expect(view.statuses()).toEqual([`${notice} Sign-in is temporarily unavailable.`]);
    const retry = view.button("Retry")!;
    expect(retry.title).toBe(notice);
    expect(document.getElementById(retry.getAttribute("aria-describedby")!)?.textContent).toBe(
      `${notice} Sign-in is temporarily unavailable.`,
    );
  } finally {
    await view.cleanup();
  }
});
