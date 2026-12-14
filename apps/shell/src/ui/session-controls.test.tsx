// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { noTrack, persistence, setup, stubService } from "../session/session.fixture.ts";
import { SessionControls } from "./SessionControls.tsx";

const mocks = vi.hoisted(() => ({ session: undefined as unknown }));

vi.mock("./context.ts", () => ({
  useShell: () => ({ session: mocks.session }),
  useShellLanguage: () => ({ t: (key: string) => key }),
}));

const notice =
  "Temporarily unable to verify your login status. Your session and drafts are preserved — please retry shortly.";

async function mount(account: Parameters<ReturnType<typeof stubService>["setAccount"]>[0]) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const service = stubService();
  service.setAccount(account);
  const storage = persistence();
  storage.set("auth.silent-opt-out", "1");
  const { session } = setup({ storage, track: noTrack });
  mocks.session = session;
  await session.getAccount();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<SessionControls />));
  const button = (name: string) =>
    [...container.querySelectorAll("button")].find((item) => item.textContent === name);
  return {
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
