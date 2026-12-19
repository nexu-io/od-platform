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

async function openMotion(path: string, state: string | object[] = "game_signed_out") {
  setupBroadcastBus();
  browserStorage("local").clear();
  browserStorage("session").clear();
  if (typeof state === "string") browserStorage("local").setItem(optOut, "1");
  const { assigned } = stubLocation(path);
  const send = vi.fn<typeof fetch>(async () =>
    Response.json(typeof state === "string" ? { state } : (state.shift() ?? {})),
  );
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
  async function signIn(payload = signedInPayload()) {
    const previous = host.querySelector("[data-motion]");
    send
      .mockResolvedValueOnce(Response.json({ state: "matched" }))
      .mockResolvedValueOnce(Response.json(payload));
    expect((await shell.session.getAccount(true)).state).toBe("signed-in");
    await vi.waitFor(() => {
      const product = host.querySelector("[data-motion]");
      expect(product).not.toBeNull();
      expect(product).not.toBe(previous);
    });
  }
  return { session: shell.session, host, account, assigned, send, signIn };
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
  const { session, host, signIn } = await openMotion("/motion/assets");
  const product = () => host.querySelector("[data-motion]");
  expect(product()).not.toBeNull();
  await signIn();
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
  "/motion?editor=",
  "/motion?template=42",
  "/motion?embed=1",
  "/motion/assets?embed=",
  "/motion/assets?template=42",
  "/motion/assets?editor=1",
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

it.each([
  "/motion/editor",
  "/motion/editor/42",
  "/motion/templates",
  "/motion?project=42",
  "/motion#project/42",
])("locks a guest on a product push to %s and reopens on replace", async (path) => {
  const { host, session, assigned } = await openMotion("/motion");
  window.history.pushState(null, "", path);
  await vi.waitFor(() => expect(host.textContent).toContain("Sign in to continue"));
  expect(host.querySelector("[data-motion]")).toBeNull();
  expect(session.requestSignIn()).toBe(true);
  expect(new URL(assigned[0]!).searchParams.get("returnTo")).toBe(path);
  window.history.replaceState(null, "", "/motion/assets");
  await vi.waitFor(() => expect(host.querySelector("[data-motion]")).not.toBeNull());
});

it.each([
  ["/motion", "/motion/editor/42", false],
  ["/motion/editor", "/motion", true],
] as const)("uses the product address after expiry from %s to %s", async (from, to, guest) => {
  const { host, session, signIn } = await openMotion(from);
  await signIn();
  const privateFrame = host.querySelector("[data-motion]");
  window.history.pushState(null, "", to);
  await session.reportAuthFailure({ status: 401, code: "game_signed_out" });
  expect(await session.getAccount()).toEqual({ state: "signed-out", guestMode: true });
  await vi.waitFor(() => {
    const frame = host.querySelector("[data-motion]");
    expect(frame).not.toBe(privateFrame);
    expect(!!frame).toBe(guest);
    expect(host.textContent?.includes("Sign in to continue")).toBe(!guest);
  });
});

it.each(["motion_signed_out", undefined])(
  "rechecks the guest session on 401 with code %s",
  async (code) => {
    const { session, send } = await openMotion("/motion");
    await session.reportAuthFailure({ status: 401, ...(code && { code }) });
    await session.getAccount();
    expect(send.mock.calls.map(([url]) => url)).toEqual([
      "/motion/_shell/session",
      "/motion/_shell/session",
    ]);
  },
);

it("replaces the private frame when a different account signs in", async () => {
  const { session, signIn } = await openMotion("/motion");
  await signIn();
  expect(session.snapshot().account.user?.id).toBe("user-1");
  await signIn(
    signedInPayload({ user: { id: "user-2", appUserId: "app-user-2", displayName: "Bob" } }),
  );
  expect(session.snapshot().account.user?.id).toBe("user-2");
});

const workspaceSwitch = "/motion/_svc/motion-api/account/workspaces/switch";
const switchable = { state: "workspace_mismatch", canSwitchWorkspace: true };
const studio = signedInPayload({
  activeWorkspace: { id: "studio", name: "Studio", role: "editor", externalWorkspaceId: "team" },
});

it.each(["/motion", "/motion/assets"])(
  "opens %s in the host workspace without signing out",
  async (path) => {
    const { host, session, send } = await openMotion(path, [
      switchable,
      { ok: true },
      { state: "matched" },
      studio,
    ]);
    expect(send.mock.calls.map(([url]) => url)).toEqual([
      "/motion/_shell/session",
      workspaceSwitch,
      "/motion/_shell/session",
      "/motion/_svc/motion-api/account/summary",
    ]);
    expect(send.mock.calls[1]?.[1]).toMatchObject({ method: "POST", body: '{"target":"game"}' });
    expect(session.snapshot()).toMatchObject({
      pair: "matched",
      account: { state: "signed-in", workspace: { id: "studio" } },
      externalWorkspaceId: "team",
    });
    expect(host.querySelector("[data-motion]")).not.toBeNull();
  },
);

it.each(["matched", "account_mismatch"])("does not switch workspaces for %s", async (state) => {
  const { host, send } = await openMotion("/motion", [{ state, canSwitchWorkspace: true }, studio]);
  expect(send.mock.calls.map(([url]) => url)).toEqual([
    "/motion/_shell/session",
    ...(state === "matched" ? ["/motion/_svc/motion-api/account/summary"] : []),
  ]);
  expect(!!host.querySelector("[data-motion]")).toBe(state === "matched");
});

it.each(["account_mismatch", "workspace_mismatch"])(
  "keeps the frame locked when the switch succeeds but a fresh check returns %s",
  async (state) => {
    const { host, send, session } = await openMotion("/motion", [
      switchable,
      { ok: true },
      { state, canSwitchWorkspace: true },
    ]);
    expect(send).toHaveBeenCalledTimes(3);
    expect(session.snapshot().pair).toBe(state);
    expect(host.querySelector("[data-motion]")).toBeNull();
    expect(host.textContent).toContain("Your account or workspace differs");
  },
);
