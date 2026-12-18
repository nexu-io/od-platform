// @vitest-environment happy-dom
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import { expect, it, onTestFinished, vi } from "vitest";
import { motionMount } from "../../../../registry/shell-mount.ts";
import { installHistoryCoordinator } from "../routing/history.ts";
import {
  setupBroadcastBus,
  signedInPayload,
  stubLocation,
} from "../session/session-browser.fixture.ts";
import { optOut } from "../session/startup-session.ts";
import { createShell } from "../shell.ts";
import { browserStorage } from "../storage/persistence.ts";
import { ShellContext } from "./context.ts";
import { MountedFrame } from "./MountedFrame.tsx";

async function openMotion(path: string, state = "game_signed_out") {
  setupBroadcastBus();
  browserStorage("local").clear();
  browserStorage("session").clear();
  browserStorage("local").setItem(optOut, "1");
  const { assigned } = stubLocation(path);
  const send = vi.fn<typeof fetch>(async () => Response.json({ state }));
  vi.stubGlobal("fetch", send);
  const history = installHistoryCoordinator();
  const shell = createShell({
    registry: {
      products: [{ name: "motion" }],
      mount: {
        ...motionMount,
        serviceBase: motionMount.servicePrefix,
        exitOrigin: location.origin,
      },
      services: { product: "/motion/_svc/motion-api", auth: "/motion/_svc/auth" },
    },
    history,
    loaders: [],
    languages: ["en"],
    defaultTitle: "Test",
    ask: () => true,
    setDocumentTitle() {},
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  onTestFinished(() => {
    root.unmount();
    shell.session.dispose();
    history.dispose();
    browserStorage("local").removeItem(optOut);
  });
  const account = await shell.session.getAccount();
  flushSync(() =>
    root.render(
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<MountedFrame />}>
              <Route path="/motion/*" element={<div data-motion="" />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </ShellContext.Provider>,
    ),
  );
  return { session: shell.session, host, account, assigned, send };
}

it.each(["/motion", "/motion/", "/motion/assets", "/motion/assets/?returnTo=%2Fgame"])(
  "mounts %s with guest controls and preserves the host login destination",
  async (path) => {
    const { host, account, assigned, send, session } = await openMotion(path);
    expect(host.querySelector("[data-motion]")).not.toBeNull();
    expect(account).toEqual({ state: "signed-out", guestMode: true });
    expect(send.mock.calls.map(([url]) => url)).toEqual(["/motion/_shell/session"]);
    expect(session.requestSignIn()).toBe(true);
    expect(new URL(assigned[0]!).pathname).toBe("/auth/login");
    expect(new URL(assigned[0]!).searchParams.get("returnTo")).toBe(path);
  },
);

it("keeps the guest mount through rejected private startup reads and locks it on mismatch", async () => {
  const { session, host, send } = await openMotion("/motion");
  const changed = vi.fn<() => void>();
  session.subscribe(changed);
  await session.reportAuthFailure({ status: 401, code: "game_signed_out" });
  expect(changed).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledOnce();
  send.mockResolvedValueOnce(Response.json({ state: "account_mismatch" }));
  await session.reportAuthFailure({ status: 403, code: "account_mismatch" });
  await session.getAccount();
  expect(session.snapshot().pair).toBe("account_mismatch");
  await vi.waitFor(() => expect(host.querySelector("[data-motion]")).toBeNull());
});

it("replaces guest and private frames across login and session expiry", async () => {
  const { session, host, send } = await openMotion("/motion/assets");
  const product = () => host.querySelector("[data-motion]");
  const guest = product();
  expect(guest).not.toBeNull();
  send
    .mockResolvedValueOnce(Response.json({ state: "matched" }))
    .mockResolvedValueOnce(Response.json(signedInPayload()));
  expect((await session.getAccount(true)).state).toBe("signed-in");
  await vi.waitFor(() => expect(product()).not.toBe(guest));
  const signedIn = product();
  expect(signedIn).not.toBeNull();
  await session.reportAuthFailure({ status: 401, code: "game_signed_out" });
  expect(await session.getAccount()).toEqual({ state: "signed-out", guestMode: true });
  await vi.waitFor(() => {
    expect(product()).not.toBeNull();
    expect(product()).not.toBe(signedIn);
  });
});

it.each([
  "/motion/editor",
  "/motion/editor/42",
  "/motion?project=42",
  "/motion?session=draft",
  "/motion#project/42",
  "/motion?page=editor",
  "/motion?templates=1",
  "/motion?hostChrome=1",
  "/motion?authorizeReturnTo=%2Fmotion%2F_svc%2Foauth%2Fauthorize",
  "/motion/assets/private",
  "/motion/assets?project=42",
  "/motion/templates",
])("keeps the sign-in gate at %s", async (path) => {
  const { host } = await openMotion(path);
  expect(host.querySelector("[data-motion]")).toBeNull();
  expect(host.textContent).toContain("Sign in to continue");
});

it.each(["motion_signed_out", "workspace_mismatch", "account_mismatch", "unavailable", "unknown"])(
  "keeps the guest entry closed for %s",
  async (state) => {
    const { host } = await openMotion("/motion/assets", state);
    expect(host.querySelector("[data-motion]")).toBeNull();
  },
);
