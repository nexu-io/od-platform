// @vitest-environment happy-dom
import migration from "../../../../registry/migration.json" with { type: "json" };
import { createShellFeatures } from "@opendesignai/shell-sdk";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { matchRoutes, MemoryRouter } from "react-router";
import * as productLoader from "../products/load.ts";
import { ProductRoute } from "../ui/ProductRoute.tsx";
import { MountedFrame } from "../ui/MountedFrame.tsx";
import { ShellContext } from "../ui/context.ts";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { motionMount } from "../../../../registry/shell-mount.ts";
import { loadRegistry, parsePublicRegistry, readInlineRegistry } from "../registry.ts";
import { remoteLoader } from "../products/remote-loader.ts";
import { createShell } from "../shell.ts";
import { shellRoutes } from "../ui/routes.tsx";
import { browserStorage } from "../storage/persistence.ts";
import { authorizationReturn, motionReturn } from "../session/mounted-session.ts";
import {
  autoLoadIframes,
  setupBroadcastBus,
  stubLocation,
  signedInPayload,
} from "../session/session-browser.fixture.ts";
import { installHistoryCoordinator } from "./history.ts";
import { startSessionRequest, takeSessionRequest } from "../session/startup-session.ts";
import { editorProject, motionExit } from "./motion.ts";

beforeEach(() => {
  setupBroadcastBus();
  window.history.replaceState(null, "", "/motion");
  browserStorage("local").clear();
  browserStorage("session").clear();
});

const mount = {
  ...motionMount,
  serviceBase: motionMount.servicePrefix,
  exitOrigin: location.origin,
};
const products = [{ name: "game" }, { name: "motion" }];
const data = { products, home: "/motion/explore", ...mount };
const editor = "/motion/editor/42?clip=1#scene";

it("keeps the default registry and rejects partial or foreign mount configuration", () => {
  expect(parsePublicRegistry({ products, home: data.home })).toEqual({ products, home: data.home });
  expect(parsePublicRegistry({ ...data, exitOrigin: "https://other.test" })).toBeUndefined();
  expect(parsePublicRegistry({ ...data, servicePrefix: "/auth" })).toBeUndefined();
});

it.each(["missing", "malformed"])(
  "restores SDK routing after a %s inline registry",
  async (input) => {
    if (input === "malformed") {
      const broken = document.createElement("script");
      broken.id = "od-public-registry";
      broken.type = "application/json";
      broken.textContent = "{";
      document.head.append(broken);
    }
    const send = vi.fn<typeof fetch>(async () => Response.json({ flags: [] }));
    vi.stubGlobal("fetch", send);
    vi.stubGlobal("EventSource", undefined);
    try {
      expect(readInlineRegistry(document)).toBeUndefined();
      const registry = await loadRegistry(async () => Response.json(data));
      expect(registry?.mount).toEqual(mount);
      expect(readInlineRegistry(document)).toEqual(registry);
      const features = await createShellFeatures();
      try {
        await vi.waitFor(() =>
          expect(send.mock.calls[0]?.[0]).toBe("/motion/_shell/ofrep/v1/evaluate/flags"),
        );
      } finally {
        await features.dispose();
      }
    } finally {
      document.getElementById("od-public-registry")?.remove();
    }
  },
);

it("leaves an unmounted registry fetch out of the document", async () => {
  await loadRegistry(async () => Response.json({ products }));
  expect(document.getElementById("od-public-registry")).toBeNull();
});

function boot() {
  const node = document.createElement("script");
  node.id = "od-public-registry";
  node.type = "application/json";
  node.textContent = JSON.stringify(data);
  document.head.append(node);
  const registry = readInlineRegistry(document);
  node.remove();
  if (!registry) throw new Error("missing registry");
  const history = installHistoryCoordinator();
  const shell = createShell({
    registry,
    loaders: [],
    history,
    languages: ["en"],
    ask: () => true,
    setDocumentTitle() {},
    defaultTitle: "Test",
  });
  return {
    shell,
    close() {
      shell.session.dispose();
      history.dispose();
    },
  };
}

it("registers only the Motion basename on startup and refresh", () => {
  stubLocation(editor);
  for (let i = 0; i < 2; i++) {
    const { shell, close } = boot();
    try {
      expect(shell.home).toBe("/motion");
      expect(shell.products.map((product) => product.name)).toEqual(["motion"]);
      expect(shell.mount?.serviceBase).toBe("/motion/_svc");
      expect(shell.links.pricing).toBe("/settings/subscription");
      const routes = shellRoutes(shell, true);
      for (const path of ["/", "/settings", "/game", ...migration.prefixes, "/Motion"]) {
        expect(matchRoutes(routes, path)).toBeNull();
        expect(shell.redirect(new URL(path, location.origin))).toBeNull();
      }
      for (const path of ["/motion", editor]) {
        expect(matchRoutes(routes, path)?.at(-1)?.route.path).toBe("/motion/*");
        expect(motionExit(mount, path, editor)).toBeUndefined();
      }
    } finally {
      close();
    }
  }
});

it.each([
  ["/motion/explore/community", "/explore/community"],
  ["/motion/studios/game/play/43", "/studios/game/play/43"],
  ["/motion/settings/account", "/settings/account"],
  ["/motion/community", "/explore/community"],
  ["/motion/billing/history", "/settings/subscription/history"],
  ["/motion/pricing/plans", "/settings/subscription/plans"],
])("replaces the old alias %s once and gives it a non-redirecting return path", (from, to) => {
  const here = from + "?tab=new#top";
  const url = new URL(motionExit(mount, here, here)!);
  expect(url.pathname).toBe(to);
  expect(url.searchParams.get("tab")).toBe("new");
  expect(url.hash).toBe("#top");
  expect(url.searchParams.get("returnTo")).toBe("/motion");
  expect(motionExit(mount, "/motion/explorer", editor)).toBeUndefined();
});

it("returns to the original page without nesting return addresses or following foreign hosts", () => {
  const back = (path: string) =>
    new URL(motionExit(mount, "/", "/motion?returnTo=" + encodeURIComponent(path))!);
  expect(back("/explore?q=1#tab").href).toBe(
    location.origin + "/explore?q=1&returnTo=%2Fmotion#tab",
  );
  for (const path of ["//other.test", "https://other.test", "/\\other.test", "/motion/explore"]) {
    expect(back(path).href).toBe(location.origin + "/?returnTo=%2Fmotion");
  }
  expect(new URL(motionExit(mount, "/settings", editor)!).searchParams.get("returnTo")).toBe(
    editor,
  );
});

it("loads only styles from the mounted release directory", () => {
  const version = "a".repeat(64);
  const source = (prefix: string) => {
    const doc = {
      location,
      getElementById: () => ({
        textContent: JSON.stringify({
          version,
          styles: [prefix + "/__od/motion/" + version + "/main.css"],
        }),
      }),
      defaultView: { HTMLScriptElement: { supports: () => true } },
    } as unknown as Document;
    return remoteLoader(doc, mount.shellAssetPrefix).sourceFor({ name: "motion" });
  };
  const release = source(mount.shellAssetPrefix);
  expect(release?.version).toBe(version);
  const base = mount.shellAssetPrefix + "/__od/motion/" + version + "/";
  const owns = (path: string) => release?.ownsLazyStyle?.(new URL(path, location.origin));
  expect(owns(base + "assets/panel.css?v=1")).toBe(true);
  expect(owns(base + "main.css?v=1")).toBe(false);
  expect(owns(base + "panel.js")).toBe(false);
  expect(owns("https://other.invalid" + base + "panel.css")).toBe(false);
  expect(owns(base.replace(version, "b".repeat(64)) + "panel.css")).toBe(false);
  expect(owns("/__od/motion/" + version + "/panel.css")).toBe(false);
  expect(source("")).toBeUndefined();
});

it("retries one timeout before interactive login and uses the mounted logout endpoint", async () => {
  const { assigned } = stubLocation(editor);
  const frames = autoLoadIframes();
  vi.useFakeTimers();
  const send = vi.fn<typeof fetch>(async () => Response.json({ state: "motion_signed_out" }));
  vi.stubGlobal("fetch", send);
  const { shell, close } = boot();
  try {
    const checking = shell.session.getAccount();
    await vi.advanceTimersByTimeAsync(30_000);
    const account = await checking;
    expect(shell.session.snapshot().pair).toBe("retry");
    expect(account.state).not.toBe("signed-in");
    expect(send.mock.calls.map(([url]) => url)).toEqual([
      "/motion/_shell/session",
      "/motion/_shell/session",
      "/motion/_shell/session",
    ]);
    expect(frames).toHaveLength(2);
    const silent = new URL(frames[0]!);
    expect(silent.pathname).toBe("/motion/_svc/auth/login");
    expect(silent.searchParams.get("prompt")).toBe("none");
    expect(silent.searchParams.get("returnTo")).toBe("/motion/_svc/auth/silent-complete");
    expect(assigned).toEqual([]);
    shell.session.requestSignIn();
    const login = new URL(assigned[0]!, location.origin);
    expect(login.pathname).toBe(silent.pathname);
    expect(login.searchParams.get("returnTo")).toBe(editor);
    await shell.session.signOut();
    expect(send).toHaveBeenCalledWith(
      "/motion/_shell/logout",
      expect.objectContaining({ method: "POST" }),
    );
  } finally {
    close();
  }
});

const openProject = "/motion/_svc/motion-api/preview/open?projectId=42";
const opened = () => Response.json({ ok: true, projectId: "42" });

function gateway(initial: string) {
  let state = initial;
  const send = vi.fn<typeof fetch>(async (input) => {
    if (input === "/motion/_shell/session")
      return Response.json({ state }, { status: state === "unavailable" ? 503 : 200 });
    if (input === openProject) return opened();
    if (String(input).includes("account/summary")) return Response.json(signedInPayload());
    return Response.json({ ok: true });
  });
  vi.stubGlobal("fetch", send);
  return {
    send,
    change(next: string) {
      state = next;
    },
  };
}

it.each(["account_mismatch", "workspace_mismatch", "game_signed_out", "unavailable", "invalid"])(
  "keeps private data locked for %s",
  async (state) => {
    const { assigned } = stubLocation(editor);
    const { send } = gateway(state);
    const { shell, close } = boot();
    try {
      await shell.session.getAccount();
      expect(shell.session.snapshot().pair).toBe(state === "invalid" ? "unavailable" : state);
      expect(send.mock.calls.map(([url]) => url)).toEqual(["/motion/_shell/session"]);
      if (state === "game_signed_out") shell.session.requestSignIn();
      const gameLogin =
        location.origin +
        "/auth/login?" +
        new URLSearchParams({ returnTo: editor, prompt: "login" });
      expect(assigned).toEqual(state === "game_signed_out" ? [gameLogin] : []);
    } finally {
      close();
    }
  },
);

it.each([true, false])(
  "rechecks the gateway after aligning the workspace or account (%s)",
  async (workspace) => {
    const { send, change } = gateway(workspace ? "workspace_mismatch" : "account_mismatch");
    const { shell, close } = boot();
    try {
      await shell.session.getAccount();
      change("matched");
      await shell.session.align(workspace);
      expect(send.mock.calls[1]?.[0]).toBe(
        workspace
          ? "/motion/_svc/motion-api/account/workspaces/switch"
          : "/motion/_svc/auth/logout",
      );
      expect(send.mock.calls[1]?.[1]?.body).toBe(workspace ? '{"target":"game"}' : undefined);
      expect(send.mock.calls[2]?.[0]).toBe("/motion/_shell/session");
      expect(send.mock.calls[3]?.[0]).toBe("/motion/_svc/motion-api/account/summary?refresh=true");
      expect(shell.session.snapshot().account.state).toBe("signed-in");
      expect(browserStorage("local").getItem("om_od_silent_signin_opt_out")).toBeNull();
    } finally {
      close();
    }
  },
);

it("keeps partial logout locked, broadcasts only after confirmation and suppresses silent re-entry", async () => {
  const store = browserStorage("local");
  const { send, change } = gateway("matched");
  const { shell, close } = boot();
  try {
    await shell.session.getAccount();
    send.mockImplementationOnce(async () => Response.json({ ok: false }, { status: 503 }));
    await shell.session.signOut();
    expect(shell.session.snapshot().pair).toBe("logout_pending");
    expect(store.getItem("ogsd.logoutPending.v1")).toBeTruthy();
    expect(store.getItem("om:account-change")).toBeNull();
    expect(store.getItem("om_od_silent_signin_opt_out")).toBe("1");
    await shell.session.signOut();
    expect(store.getItem("ogsd.logoutPending.v1")).toBeNull();
    expect(JSON.parse(store.getItem("om:account-change")!)).toMatchObject({ signedOut: true });
    change("motion_signed_out");
    const frames = autoLoadIframes();
    await shell.session.getAccount(true);
    expect(frames).toHaveLength(0);
  } finally {
    close();
  }
});

it("rechecks on peer changes and ignores a late response from the previous account", async () => {
  const { send, change } = gateway("matched");
  const { shell, close } = boot();
  const old = Promise.withResolvers<Response>();
  send.mockImplementationOnce(() => old.promise);
  try {
    const listen = vi.spyOn(window, "addEventListener");
    shell.session.start();
    change("account_mismatch");
    const key = "om:account-change";
    browserStorage("local").setItem(
      key,
      JSON.stringify({ revision: crypto.randomUUID(), signedOut: false }),
    );
    const changeListener = listen.mock.calls.find(([type]) => type === "storage")?.[1];
    if (typeof changeListener !== "function") throw new Error("Missing storage listener");
    changeListener(new StorageEvent("storage", { key }));
    await vi.waitFor(() => expect(shell.session.snapshot().pair).toBe("account_mismatch"));
    old.resolve(Response.json({ state: "matched" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(shell.session.snapshot().pair).toBe("account_mismatch");
    expect(send.mock.calls.some(([url]) => String(url).includes("account/summary"))).toBe(false);
  } finally {
    close();
  }
});

it("resumes only an exact, single authorization path and rejects unsafe login returns", () => {
  const target = "/motion/_svc/oauth/authorize?client_id=demo&state=test";
  const param = "?authorizeReturnTo=" + encodeURIComponent(target);
  expect(authorizationReturn(mount, param)).toBe(target);
  for (const input of [
    param + "&" + param.slice(1),
    param.replace("authorize", "authorizeX"),
    "?authorizeReturnTo=//example.org/x",
    "?authorizeReturnTo=/motion/_svc/oauth/authorize/other",
  ]) {
    expect(authorizationReturn(mount, input)).toBeUndefined();
  }
  for (const path of [
    "//evil.test",
    "/motion/_svc/auth/login",
    "/motion/%2e%2e/settings",
    "/motion?returnTo=//host",
    "/motion/_shell/session",
  ])
    expect(motionReturn(path, mount)).toBe("/motion");
});

it("does not automatically log in without shared storage", async () => {
  const frames = autoLoadIframes();
  gateway("motion_signed_out");
  const { shell, close } = boot();
  const getter = vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
    throw new DOMException("Storage disabled", "SecurityError");
  });
  try {
    await shell.session.getAccount();
    expect(shell.session.snapshot().pair).toBe("motion_signed_out");
    expect(frames).toHaveLength(0);
  } finally {
    getter.mockRestore();
    close();
  }
});

function captureFrames() {
  const frames: HTMLIFrameElement[] = [];
  vi.spyOn(document.body, "appendChild").mockImplementation(((node: Node) => {
    if (node instanceof HTMLIFrameElement) frames.push(node);
    return node;
  }) as typeof document.body.appendChild);
  return frames;
}

it.each([
  [6000, "matched"],
  [14_999, "matched"],
  [15_000, "matched"],
  [15_000, "account_mismatch"],
] as const)(
  "honors the %i ms session probe returning %s without retrying",
  async (delay, state) => {
    const { change, send } = gateway("motion_signed_out");
    const { shell, close } = boot();
    const frames = captureFrames();
    vi.useFakeTimers();
    try {
      const checking = shell.session.getAccount();
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(send).toHaveBeenCalledOnce();
      change(state);
      await vi.advanceTimersByTimeAsync(1);
      if (delay < 15_000) {
        const frame = frames[0]!;
        Object.defineProperty(frame, "contentWindow", {
          value: { location: new URL("/motion/_svc/auth/silent-complete", location.origin) },
        });
        frame.dispatchEvent(new Event("load"));
      }
      await checking;
      expect(shell.session.snapshot().pair).toBe(state);
      expect(frames).toHaveLength(1);
    } finally {
      close();
    }
  },
);

it("checks the session again after the exact silent landing and attempts only once", async () => {
  const { send } = gateway("motion_signed_out");
  const { shell, close } = boot();
  const frames = captureFrames();
  try {
    const checking = shell.session.getAccount();
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    const frame = frames[0]!;
    const landing = new URL("/auth/silent-complete", location.origin);
    Object.defineProperty(frame, "contentWindow", { value: { location: landing } });
    frame.dispatchEvent(new Event("load"));
    await Promise.resolve();
    expect(send).toHaveBeenCalledOnce();
    landing.pathname = "/motion/_svc/auth/silent-complete";
    landing.search = "?od_sso=miss";
    frame.dispatchEvent(new Event("load"));
    await checking;
    expect(shell.session.snapshot().pair).toBe("continue");
    await shell.session.getAccount(true);
    expect(frames).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(3);
  } finally {
    close();
  }
});

const pendingKey = "ogsd.logoutPending.v1";
const revisionKey = "om:account-change";
const optOutKey = "om_od_silent_signin_opt_out";
function changeAccount(signedOut = false) {
  const next = JSON.stringify({ revision: crypto.randomUUID(), signedOut });
  browserStorage("local").setItem(revisionKey, next);
  return next;
}

it.each(["reload", "retry", "storage"])(
  "drops a previous account's failed logout on %s",
  async (action) => {
    const store = browserStorage("local");
    const first = changeAccount();
    const { send } = gateway("matched");
    let page = boot();
    try {
      const listen = vi.spyOn(window, "addEventListener");
      page.shell.session.start();
      await page.shell.session.getAccount();
      send.mockImplementationOnce(async () => Response.json({ ok: false }, { status: 503 }));
      await page.shell.session.signOut();
      expect(page.shell.session.snapshot().pair).toBe("logout_pending");
      expect(JSON.parse(store.getItem(pendingKey)!)).toMatchObject({
        generation: first,
        from: "motion",
      });
      const second = changeAccount();
      send.mockClear();
      if (action === "reload") {
        page.close();
        page = boot();
        await page.shell.session.getAccount();
      } else if (action === "retry") {
        await page.shell.session.signOut();
      } else {
        const listener = listen.mock.calls.find(([type]) => type === "storage")?.[1];
        if (typeof listener !== "function") throw new Error("Missing storage listener");
        listener(new StorageEvent("storage", { key: revisionKey }));
      }
      await vi.waitFor(() => expect(page.shell.session.snapshot().pair).toBe("matched"));
      expect(store.getItem(pendingKey)).toBeNull();
      expect(store.getItem(revisionKey)).toBe(second);
      expect(send.mock.calls.map(([url]) => url)).toEqual([
        "/motion/_shell/session",
        expect.stringContaining("/motion/_svc/motion-api/account/summary"),
      ]);
    } finally {
      page.close();
    }
  },
);

it.each([false, true])(
  "rechecks after a confirmed logout races a revision change (replacement %s)",
  async (replacement) => {
    const store = browserStorage("local");
    const { send, change } = gateway("matched");
    const { shell, close } = boot();
    try {
      await shell.session.getAccount();
      const response = Promise.withResolvers<Response>();
      send.mockImplementationOnce(() => response.promise);
      const signOut = shell.session.signOut();
      await vi.waitFor(() => expect(send.mock.calls.at(-1)?.[0]).toBe("/motion/_shell/logout"));
      const next = changeAccount();
      const ticket = JSON.stringify({
        from: "game",
        revision: crypto.randomUUID(),
        startedAt: Date.now(),
      });
      if (replacement) store.setItem(pendingKey, ticket);
      change("game_signed_out");
      response.resolve(Response.json({ ok: true }));
      await signOut;
      await vi.waitFor(() =>
        expect(shell.session.snapshot().pair).toBe(
          replacement ? "game_logout_pending" : "game_signed_out",
        ),
      );
      expect(store.getItem(pendingKey)).toBe(replacement ? ticket : null);
      expect(store.getItem(revisionKey)).toBe(next);
      expect(shell.session.snapshot().message).toBe("");
      if (replacement) await shell.session.signOut();
      expect(send.mock.calls.filter(([url]) => String(url).endsWith("/logout"))).toHaveLength(1);
    } finally {
      close();
    }
  },
);

it.each(["pageshow", "focus", "visibilitychange", "online", "pending"])(
  "locks Motion on %s after peer logout or a persisted page restore before the response",
  async (trigger) => {
    stubLocation(editor);
    const { send } = gateway("matched");
    const { shell, close } = boot();
    const { host, root } = renderFrame(shell);
    const check = Promise.withResolvers<Response>();
    try {
      const listened = vi.spyOn(window, "addEventListener");
      const visible = vi.spyOn(document, "addEventListener");
      shell.session.start();
      await shell.session.getAccount();
      await vi.waitFor(() => expect(host.querySelector("#od-main-content")).not.toBeNull());
      send.mockClear();
      let oldFrameAtRequest = false;
      send.mockImplementationOnce(() => {
        oldFrameAtRequest = Boolean(host.querySelector("#od-main-content"));
        return check.promise;
      });
      if (trigger === "pending") {
        browserStorage("local").setItem(
          pendingKey,
          JSON.stringify({ from: "motion", generation: "initial" }),
        );
      } else if (trigger !== "pageshow") changeAccount(true);
      const event = trigger === "pending" ? "focus" : trigger;
      const calls = event === "visibilitychange" ? visible.mock.calls : listened.mock.calls;
      const listener = calls.find(([type]) => type === event)?.[1];
      if (typeof listener !== "function") throw new Error("Missing " + event + " listener");
      listener(Object.assign(new Event(event), { persisted: event === "pageshow" }));
      expect(oldFrameAtRequest).toBe(false);
      expect(host.querySelector("#od-main-content")).toBeNull();
      expect(shell.session.snapshot().loading).toBe(true);
      expect(shell.session.snapshot().pair).toBeUndefined();
      expect(send.mock.calls.map(([url]) => url)).toEqual(
        trigger === "pending" ? [] : ["/motion/_shell/session"],
      );
    } finally {
      root.unmount();
      close();
      check.resolve(Response.json({ state: "game_signed_out" }));
    }
  },
);

it.each(["focus", "visibilitychange", "online"])(
  "rechecks a missed settings revision on %s without replacing the editor",
  async (event) => {
    stubLocation(editor);
    const { send } = gateway("matched");
    const { shell, close } = boot();
    const { host, root } = renderFrame(shell);
    try {
      const target = event === "visibilitychange" ? document : window;
      const listen = vi.spyOn(target, "addEventListener");
      shell.session.start();
      await shell.session.getAccount();
      await vi.waitFor(() => expect(host.querySelector("#od-main-content")).not.toBeNull());
      const frame = host.querySelector("#od-main-content");
      send.mockClear();
      changeAccount();
      const listener = listen.mock.calls.find(([name]) => name === event)?.[1];
      if (typeof listener !== "function") throw new Error("Missing " + event);
      listener(new Event(event));
      expect(host.querySelector("#od-main-content")).toBe(frame);
      await shell.session.getAccount();
      expect(send).toHaveBeenCalledTimes(3);
      expect(host.querySelector("#od-main-content")).toBe(frame);
    } finally {
      root.unmount();
      close();
    }
  },
);

it.each(["matched", "game_signed_out", "account_mismatch"])(
  "starts silent repair on confirmed logout and waits for the final %s probe",
  async (state) => {
    const { send, change } = gateway("account_mismatch");
    const { shell, close } = boot();
    try {
      await shell.session.getAccount();
      send.mockImplementationOnce(async () =>
        Response.json({ ok: true, state: "motion_signed_out" }),
      );
      change(state);
      const frames = captureFrames();
      vi.useFakeTimers();
      const repair = shell.session.align(false);
      await shell.session.align(false);
      await vi.advanceTimersByTimeAsync(0);
      await shell.session.align(false);
      expect(frames).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(6100);
      expect(frames).toHaveLength(1);
      expect(send.mock.calls.map(([url]) => url)).toEqual([
        "/motion/_shell/session",
        "/motion/_svc/auth/logout",
      ]);
      expect(shell.session.snapshot().account.state).toBe("unavailable");
      const frame = frames[0]!;
      Object.defineProperty(frame, "contentWindow", {
        value: { location: new URL("/motion/_svc/auth/silent-complete", location.origin) },
      });
      frame.dispatchEvent(new Event("load"));
      await repair;
      expect(send.mock.calls[2]?.[0]).toBe("/motion/_shell/session");
      expect(shell.session.snapshot().pair).toBe(
        state === "account_mismatch" ? "choose_account" : state,
      );
      expect(
        send.mock.calls.filter(([url]) => String(url).includes("account/summary")),
      ).toHaveLength(state === "matched" ? 1 : 0);
      await shell.session.getAccount(true);
      expect(send.mock.calls.filter(([url]) => url === "/motion/_shell/session")).toHaveLength(3);
    } finally {
      close();
    }
  },
);

it("discards a confirmed logout hint on a new host revision", async () => {
  const { send, change } = gateway("account_mismatch");
  const { shell, close } = boot();
  try {
    await shell.session.getAccount();
    send.mockImplementationOnce(async () => {
      changeAccount();
      change("game_signed_out");
      return Response.json({ ok: true, state: "motion_signed_out" });
    });
    await shell.session.align(false);
    expect(send.mock.calls[2]?.[0]).toBe("/motion/_shell/session");
    expect(shell.session.snapshot().pair).toBe("game_signed_out");
    expect(document.querySelector("iframe")).toBeNull();
  } finally {
    close();
  }
});

it("permits one requested account repair despite opt-out and one bounded silent sequence per revision", async () => {
  const store = browserStorage("local");
  store.setItem(optOutKey, "1");
  const { change } = gateway("account_mismatch");
  const { shell, close } = boot();
  const frames = autoLoadIframes();
  vi.useFakeTimers();
  try {
    await shell.session.getAccount();
    change("motion_signed_out");
    const repair = shell.session.align(false);
    await vi.advanceTimersByTimeAsync(9999);
    expect(shell.session.snapshot().loading).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    await repair;
    expect(shell.session.snapshot().pair).toBe("retry");
    expect(frames).toHaveLength(1);
    expect(store.getItem(optOutKey)).toBe("1");
    await shell.session.getAccount(true);
    expect(frames).toHaveLength(1);
    changeAccount();
    await shell.session.getAccount(true);
    expect(frames).toHaveLength(1);
    store.removeItem(optOutKey);
    const login = shell.session.getAccount(true);
    await vi.advanceTimersByTimeAsync(30_000);
    await login;
    await shell.session.getAccount(true);
    expect(frames).toHaveLength(3);
  } finally {
    close();
  }
});

it("drops browser diagnostics before a match and across a session lock", async () => {
  const { send, change } = gateway("matched");
  const { shell, close } = boot();
  const diagnostics = shell.tracking.diagnostics;
  try {
    diagnostics.record("unhandled_error", "before");
    await diagnostics.flush();
    expect(send).not.toHaveBeenCalled();
    await shell.session.getAccount();
    diagnostics.record("unhandled_error", "discard");
    change("account_mismatch");
    await shell.session.getAccount(true);
    diagnostics.record("unhandled_error", "locked");
    change("matched");
    await shell.session.getAccount(true);
    diagnostics.record("unhandled_error", "after");
    await diagnostics.flush();
    const posts = send.mock.calls.filter(([url]) => String(url).endsWith("/diagnostics/events"));
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0]?.[1]?.body)).errors).toEqual([
      expect.objectContaining({ message: "after" }),
    ]);
  } finally {
    close();
  }
});

it("clears a failed workspace repair message when account repair begins", async () => {
  const { send, change } = gateway("workspace_mismatch");
  const { shell, close } = boot();
  try {
    await shell.session.getAccount();
    send.mockImplementationOnce(async () => Response.json({ ok: false }, { status: 403 }));
    await shell.session.align(true);
    expect(shell.session.snapshot().message).toContain("Could not switch workspaces");
    change("game_signed_out");
    await shell.session.align(false);
    expect(shell.session.snapshot().pair).toBe("game_signed_out");
    expect(shell.session.snapshot().message).toBe("");
  } finally {
    close();
  }
});

function renderFrame(shell: ReturnType<typeof createShell>) {
  const host = document.createElement("div");
  const root = createRoot(host);
  flushSync(() =>
    root.render(
      createElement(
        ShellContext.Provider,
        { value: shell },
        createElement(MemoryRouter, { initialEntries: [editor] }, createElement(MountedFrame)),
      ),
    ),
  );

  return { host, root };
}

it.each([
  [editor, "42"],
  ["/motion/editor/42//", "42"],
  ["/motion/editor//?project=42", "42"],
  ["/motion//?project=42", "42"],
  ["/motion//#project/42", "42"],
  ["/motion/editor/p%2B1/?project=other", "p+1"],
  ["/motion/editor?project=p#project/other", "p"],
  ["/motion/#project/p?t=3", "p"],
  ["/motion", undefined],
  ["/motion/?page=game&project=p", undefined],
  ["/motion/community?project=p", undefined],
])("resolves the mounted editor target for %s", (href, id) => {
  expect(editorProject(mount, href)).toBe(id);
});

function beginStartup(
  shell: ReturnType<typeof createShell>,
  prefix: string = mount.shellAssetPrefix,
) {
  const wrapper = document.createElement("div");
  wrapper.innerHTML = `<script type="module" src="${prefix}/assets/index.js"></script>`;
  document.head.append(wrapper);
  try {
    startSessionRequest(document, shell.storage);
  } finally {
    wrapper.remove();
  }
}

it("skips the early check for unmounted assets, host aliases and pending logout", () => {
  const { send } = gateway("matched");
  const { shell, close } = boot();
  try {
    beginStartup(shell, "");
    stubLocation("/motion/settings");
    beginStartup(shell);
    stubLocation(editor);
    browserStorage("local").setItem(pendingKey, "pending");
    beginStartup(shell);
    expect(send).not.toHaveBeenCalled();
  } finally {
    close();
  }
});

function holdChecks() {
  const { send, change } = gateway("matched");
  const session = Promise.withResolvers<Response>();
  const summary = Promise.withResolvers<Response>();
  const project = Promise.withResolvers<Response>();
  send
    .mockImplementationOnce(() => session.promise)
    .mockImplementationOnce(() => summary.promise)
    .mockImplementationOnce(() => project.promise);
  return { send, change, session, summary, project };
}

const previewBody = {
  ok: true,
  projectId: "42",
  sessionId: "session-42",
  artifact: { url: "/example" },
  revision: 7,
};

async function mountPreview() {
  stubLocation(editor);
  const { send } = gateway("matched");
  send
    .mockImplementationOnce(async () => Response.json({ state: "matched" }))
    .mockImplementationOnce(async () => Response.json(signedInPayload()))
    .mockImplementationOnce(async () => Response.json(previewBody));
  const { shell, close } = boot();
  const root = createRoot(document.createElement("div"));
  type Binding = NonNullable<ReturnType<NonNullable<typeof shell.session.bindPreview>>>;
  type MotionPreviewContext = Binding["context"];
  const mounted = Promise.withResolvers<MotionPreviewContext>();
  const load = vi.spyOn(productLoader, "loadProductModule").mockResolvedValue({
    status: "ready",
    module: {
      mount(_element, context) {
        mounted.resolve(context as typeof context & MotionPreviewContext);
        return { unmount() {} };
      },
    },
  });
  onTestFinished(() => {
    root.unmount();
    load.mockRestore();
    close();
  });
  const start = Date.now();
  await shell.session.getAccount();
  root.render(
    createElement(
      ShellContext.Provider,
      { value: shell },
      createElement(ProductRoute, { product: shell.products[0]! }),
    ),
  );
  const { takeVerifiedPreview, getPreviewScope } = await mounted.promise;
  const scope = getPreviewScope();
  expect(scope).toEqual({
    generation: expect.any(String),
    accountId: "user-1",
    workspaceId: "personal",
  });
  expect(shell.session.bindPreview?.()).toBeUndefined();
  return { takeVerifiedPreview, getPreviewScope, start, scope, root, send };
}

it("hands the full response to exactly one concurrent caller", async () => {
  const { takeVerifiedPreview, getPreviewScope, start, scope, send } = await mountPreview();
  const take = () => takeVerifiedPreview("42");
  const [first, second] = await Promise.all([
    Promise.resolve().then(take),
    Promise.resolve().then(take),
  ]);
  expect(first).toEqual({
    ...scope,
    projectId: "42",
    verifiedAt: expect.any(Number),
    body: previewBody,
  });
  expect(first?.verifiedAt).toBeGreaterThanOrEqual(start);
  expect(first?.verifiedAt).toBeLessThanOrEqual(Date.now());
  expect(second).toBeUndefined();
  expect(take()).toBeUndefined();
  expect(getPreviewScope()).toEqual(scope);
  expect(send.mock.calls.filter(([url]) => url === openProject)).toHaveLength(1);
});

it("revokes the unclaimed response on Motion unmount", async () => {
  const { root, getPreviewScope, takeVerifiedPreview } = await mountPreview();
  root.unmount();
  expect(getPreviewScope()).toBeUndefined();
  expect(takeVerifiedPreview("42")).toBeUndefined();
});

it.each([
  "project",
  "away and back",
  "account",
  "workspace",
  "generation",
  "revision",
  "logout",
  "pending",
  "host switch",
  "expired",
  "dispose",
])("rejects a preview after a change to %s", async (change) => {
  stubLocation(editor);
  gateway("matched");
  const { shell, close } = boot();
  try {
    const account = await shell.session.getAccount();
    const binding = shell.session.bindPreview?.();
    if (!binding) throw new Error("missing preview binding");
    const { takeVerifiedPreview } = binding.context;
    if (change === "away and back") {
      window.history.pushState(null, "", "/motion/editor/43");
      window.history.pushState(null, "", editor);
    }
    if (change === "account") account.user!.id = "other";
    if (change === "workspace") account.workspace!.id = "other";
    if (change === "generation") shell.storage.set("auth.logout-sync", "1");
    if (change === "revision") changeAccount();
    if (change === "logout") await shell.session.signOut();
    if (change === "pending") browserStorage("local").setItem(pendingKey, "pending");
    if (change === "host switch") beginSwitch("pending");
    if (change === "expired") vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5001);
    if (change === "dispose") shell.session.dispose();
    expect(takeVerifiedPreview(change === "project" ? "43" : "42")).toBeUndefined();
  } finally {
    vi.restoreAllMocks();
    close();
  }
});

it("counts time waiting for the account summary against preview freshness", async () => {
  stubLocation(editor);
  const { session, summary, project, send } = holdChecks();
  const { shell, close } = boot();
  const clock = vi.spyOn(Date, "now");
  try {
    const result = shell.session.getAccount();
    session.resolve(Response.json({ state: "matched" }));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    project.resolve(opened());
    await new Promise((resolve) => setTimeout(resolve, 0));
    clock.mockReturnValue(Date.now() + 5_001);
    summary.resolve(Response.json(signedInPayload()));
    await result;
    expect(shell.session.snapshot().pair).toBe("matched");
    expect(shell.session.bindPreview?.()).toBeUndefined();
  } finally {
    clock.mockRestore();
    close();
  }
});

it.each(["summary", "offline", "both", "wrong project", "failed project"])(
  "shares one startup request and gates the frame on both parallel results (%s)",
  async (outcome) => {
    stubLocation(editor);
    const { send, session, summary, project } = holdChecks();
    const { shell, close } = boot();
    const { host, root } = renderFrame(shell);
    try {
      beginStartup(shell);
      expect(send).toHaveBeenCalledOnce();
      shell.session.start();
      const result = shell.session.getAccount();
      expect(send).toHaveBeenCalledOnce();
      session.resolve(Response.json({ state: "matched" }));
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
      expect(send.mock.calls.map(([url]) => url)).toEqual([
        "/motion/_shell/session",
        "/motion/_svc/motion-api/account/summary",
        openProject,
      ]);
      expect(send.mock.calls[2]?.[1]).toMatchObject({ method: "POST", cache: "no-store" });
      if (outcome === "summary") project.resolve(opened());
      else summary.resolve(Response.json(signedInPayload()));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(host.querySelector("#od-main-content")).toBeNull();
      expect(shell.session.snapshot().pair).toBeUndefined();
      if (outcome === "summary") summary.resolve(new Response(null, { status: 503 }));
      else if (outcome === "failed project")
        project.resolve(Response.json({ ok: false, projectId: "42" }));
      else if (outcome === "wrong project")
        project.resolve(Response.json({ ok: true, projectId: "other" }));
      else if (outcome === "offline") project.resolve(new Response(null, { status: 503 }));
      else project.resolve(opened());
      await result;
      expect(shell.session.snapshot().pair).toBe(outcome === "both" ? "matched" : "unavailable");
      await vi.waitFor(() =>
        expect(Boolean(host.querySelector("#od-main-content"))).toBe(outcome === "both"),
      );
      expect(Boolean(shell.session.bindPreview?.())).toBe(outcome === "both");
      await shell.session.getAccount(true);
      expect(send.mock.calls.filter(([url]) => url === openProject)).toHaveLength(2);
      expect(send.mock.calls.filter(([url]) => url === "/motion/_shell/session")).toHaveLength(2);
    } finally {
      root.unmount();
      close();
    }
  },
);

it("discards a completed early check when the account changed before startup", async () => {
  stubLocation(editor);
  const { send, change } = gateway("matched");
  const { shell, close } = boot();
  try {
    beginStartup(shell);
    changeAccount();
    change("workspace_mismatch");
    shell.session.start();
    await shell.session.getAccount();
    expect(shell.session.snapshot().pair).toBe("workspace_mismatch");
    expect(send.mock.calls.map(([url]) => url)).toEqual(Array(2).fill("/motion/_shell/session"));
  } finally {
    close();
  }
});

it.each([
  "account_mismatch",
  "workspace_mismatch",
  "unavailable",
  "game_signed_out",
  "logout",
  "revision",
  "generation",
  "route",
])("drops late parallel results after %s", async (state) => {
  stubLocation(editor);
  const { send, session, summary, project, change } = holdChecks();
  const { shell, close } = boot();
  const { host, root } = renderFrame(shell);
  try {
    const listen = vi.spyOn(window, "addEventListener");
    shell.session.start();
    const result = shell.session.getAccount();
    session.resolve(Response.json({ state: "matched" }));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    if (state === "logout") await shell.session.signOut();
    else if (state === "generation") shell.storage.set("auth.logout-sync", "1");
    else if (state === "route") window.history.replaceState(null, "", "/motion/editor/another");
    else {
      changeAccount();
      if (state !== "revision") {
        change(state);
        const handler = listen.mock.calls.find(([type]) => type === "storage")?.[1];
        if (typeof handler !== "function") throw new Error("Missing storage listener");
        handler(new StorageEvent("storage", { key: revisionKey }));
        await shell.session.getAccount();
      }
    }
    const invalidated = !["revision", "generation", "route"].includes(state);
    expect(send.mock.calls[1]?.[1]?.signal?.aborted).toBe(invalidated);
    expect(send.mock.calls[2]?.[1]?.signal?.aborted).toBe(invalidated);
    summary.resolve(Response.json(signedInPayload()));
    project.resolve(opened());
    await result;
    expect(shell.session.snapshot().pair).toBe(
      state === "logout" ? "game_signed_out" : invalidated ? state : "unavailable",
    );
    expect(host.querySelector("#od-main-content")).toBeNull();
  } finally {
    root.unmount();
    close();
  }
});

it("returns to the project list without retrying a previous account's project", async () => {
  stubLocation(editor);
  const { send } = gateway("account_mismatch");
  const { shell, close } = boot();
  const { host, root } = renderFrame(shell);
  try {
    await shell.session.getAccount();
    send.mockImplementation(async (url) => {
      if (url === openProject) return Response.json({ ok: false }, { status: 404 });
      if (String(url).includes("account/summary")) return Response.json(signedInPayload());
      if (url === "/motion/_shell/session") return Response.json({ state: "matched" });
      return Response.json({ ok: true });
    });
    await shell.session.align(false);
    await vi.waitFor(() =>
      expect(host.textContent).toContain("This project is not in your current account."),
    );
    expect(host.querySelector("button, #od-main-content")).toBeNull();
    const link = host.querySelector("a");
    expect(link?.textContent).toBe("Project list");
    expect(link?.getAttribute("href")).toBe(mount.mountBase);
    expect(send.mock.calls.filter(([url]) => url === openProject)).toHaveLength(1);
    await shell.session.getAccount(true);
    expect(shell.session.snapshot().pair).toBe("previous_account_project");
    window.history.replaceState(null, "", mount.mountBase);
    await shell.session.getAccount(true);
    await vi.waitFor(() => expect(host.querySelector("#od-main-content")).not.toBeNull());
    expect(send.mock.calls.filter(([url]) => url === openProject)).toHaveLength(2);
  } finally {
    root.unmount();
    close();
  }
});

it.each([403, 404, 410])(
  "offers recovery without mounting a denied project (%s)",
  async (status) => {
    stubLocation(editor);
    const { send } = gateway("matched");
    const { shell, close } = boot();
    const { host, root } = renderFrame(shell);
    try {
      send
        .mockImplementationOnce(async () => Response.json({ state: "matched" }))
        .mockImplementationOnce(async () => Response.json(signedInPayload()))
        .mockImplementationOnce(async () => Response.json({ ok: false }, { status }));
      await shell.session.getAccount();
      await vi.waitFor(() => expect(host.textContent).toContain("Could not open project"));
      expect(host.querySelector("#od-main-content")).toBeNull();
      expect(shell.session.snapshot().account.state).toBe("signed-in");
      expect(host.querySelector("a")?.href).toBe(motionExit(mount, "/", editor));
      const retry = host.querySelector("button");
      expect(retry?.textContent).toBe("Retry");
      retry?.click();
      await vi.waitFor(() => expect(host.querySelector("#od-main-content")).not.toBeNull());
      expect(send.mock.calls.filter(([url]) => url === openProject)).toHaveLength(2);
    } finally {
      root.unmount();
      close();
    }
  },
);

it.each([
  ["account_mismatch", 200],
  ["workspace_mismatch", 200],
  ["account_mismatch", 403],
  ["workspace_mismatch", 403],
] as const)(
  "honors a gateway %s on the project read with summary status %s",
  async (state, status) => {
    stubLocation(editor);
    const { send } = gateway("matched");
    const { shell, close } = boot();
    try {
      const clear = vi.spyOn(shell.session.intents, "clear");
      send
        .mockImplementationOnce(async () => Response.json({ state: "matched" }))
        .mockImplementationOnce(async () =>
          Response.json(status === 200 ? signedInPayload() : { state }, { status }),
        )
        .mockImplementationOnce(async () => Response.json({ state }, { status: 403 }));
      await shell.session.getAccount();
      expect(shell.session.snapshot().pair).toBe(state);
      expect(clear).toHaveBeenCalledOnce();
      expect(shell.session.snapshot().account.state).toBe("unavailable");
    } finally {
      close();
    }
  },
);

it.each([
  ["/motion", editor, false],
  [editor, "/motion", false],
  [editor, "/motion/editor/43", false],
  [editor, "/motion/editor/43", true],
] as const)(
  "preserves the live frame on %s → %s during refresh (forced %s)",
  async (from, to, force) => {
    stubLocation(from);
    const { send } = gateway("matched");
    const { shell, close } = boot();
    await shell.session.getAccount();
    const { host, root } = renderFrame(shell);
    const summary = Promise.withResolvers<Response>();
    try {
      const frame = host.querySelector("#od-main-content");
      expect(frame).not.toBeNull();
      send.mockClear();
      send
        .mockImplementationOnce(async () => Response.json({ state: "matched" }))
        .mockImplementationOnce(() => summary.promise);
      if (!force) shell.session.revalidate();
      const result = shell.session.getAccount(force);
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(from === editor ? 3 : 2));
      window.history.pushState(null, "", to);
      const target = editorProject(mount, to);
      send.mockImplementationOnce(async () => Response.json({ ok: true, projectId: target }));
      summary.resolve(Response.json(signedInPayload()));
      await result;
      const checks = send.mock.calls
        .map(([url]) => url)
        .filter((url) => String(url).includes("preview/open"));
      expect(checks).toEqual([
        ...(from === editor ? [openProject] : []),
        ...(target ? [openProject.replace("42", target)] : []),
      ]);
      expect(shell.session.snapshot().pair).toBe("matched");
      expect(host.querySelector("#od-main-content")).toBe(frame);
    } finally {
      root.unmount();
      close();
    }
  },
);

it.each(["abort", "alias", "target", "pagehide"])(
  "discards an unclaimed startup request on %s",
  (reason) => {
    stubLocation(editor);
    const { send } = gateway("matched");
    const { shell, close } = boot();
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    try {
      const controller = new AbortController();
      beginStartup(shell);
      if (reason === "abort") controller.abort();
      if (reason === "alias") stubLocation("/motion/settings");
      if (reason === "target") stubLocation("/motion/editor/43");
      if (reason === "pagehide") {
        const hide = add.mock.calls.find(([name]) => name === "pagehide")?.[1];
        if (typeof hide !== "function") throw new Error("Missing pagehide listener");
        hide(new Event("pagehide"));
      }
      expect(remove.mock.calls.some(([name]) => name === "storage")).toBe(reason === "pagehide");
      expect(takeSessionRequest(document, controller.signal)).toBeUndefined();
      expect(send.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
      expect(remove).toHaveBeenCalledWith("storage", expect.any(Function));
    } finally {
      close();
    }
  },
);

it("rejects a matched startup response from a different release after handoff", async () => {
  stubLocation(editor);
  vi.stubGlobal(Symbol.for("od.shell.release.v1"), undefined);
  const meta = document.createElement("meta");
  meta.name = "od-release";
  meta.content = "sha256:" + "a".repeat(64);
  document.head.append(meta);
  const { send, session } = holdChecks();
  const { shell, close } = boot();
  try {
    beginStartup(shell);
    shell.session.start();
    const result = shell.session.getAccount();
    session.resolve(
      Response.json(
        { state: "matched" },
        {
          headers: { "X-OD-Release": "sha256:" + "b".repeat(64) },
        },
      ),
    );
    await result;
    expect(shell.session.snapshot().pair).toBe("unavailable");
    expect(send).toHaveBeenCalledOnce();
  } finally {
    close();
    meta.remove();
  }
});

it("bounds a live route recheck and discards the response if the target moves again", async () => {
  const { send } = gateway("matched");
  const { shell, close } = boot();
  try {
    await shell.session.getAccount();
    const summary = Promise.withResolvers<Response>();
    const project = Promise.withResolvers<Response>();
    send
      .mockClear()
      .mockImplementationOnce(async () => Response.json({ state: "matched" }))
      .mockImplementationOnce(() => summary.promise)
      .mockImplementationOnce(() => project.promise);
    const result = shell.session.getAccount(true);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    window.history.pushState(null, "", editor);
    summary.resolve(Response.json(signedInPayload()));
    await vi.waitFor(() => expect(send.mock.calls[2]?.[0]).toBe(openProject));
    window.history.pushState(null, "", "/motion/editor/43");
    project.resolve(opened());
    await result;
    expect(send).toHaveBeenCalledTimes(3);
    expect(shell.session.snapshot().pair).toBe("unavailable");
  } finally {
    close();
  }
});

const switchKey = "om:account-switch-pending";

function beginSwitch(id: string, via = "switch") {
  browserStorage("local").setItem(switchKey, JSON.stringify({ v: 1, id, via, at: Date.now() }));
}

it.each([
  ["cancel", "matched"],
  ["complete", "account_mismatch"],
  ["failed check", "unavailable"],
] as const)(
  "hides the mounted editor synchronously and rechecks only when the latest host switch ends (%s)",
  async (end, state) => {
    stubLocation(editor);
    const { send, change } = gateway("matched");
    const { shell, close } = boot();
    const { host, root } = renderFrame(shell);
    const store = browserStorage("local");
    const delayed = Promise.withResolvers<Response>();
    try {
      const listen = vi.spyOn(window, "addEventListener");
      shell.session.start();
      const onStorage = listen.mock.calls.find(([type]) => type === "storage")?.[1];
      if (typeof onStorage !== "function") throw new Error("Missing storage listener");
      await shell.session.getAccount();
      await vi.waitFor(() => expect(host.querySelector("#od-main-content")).not.toBeNull());
      send.mockImplementationOnce(() => delayed.promise);
      const refresh = shell.session.getAccount(true);
      send.mockClear();
      beginSwitch("first");
      onStorage(new StorageEvent("storage", { key: switchKey }));
      expect(host.querySelector("#od-main-content")).toBeNull();
      expect(shell.session.snapshot().loading).toBe(true);
      delayed.resolve(Response.json({ state: "matched" }));
      await refresh;
      beginSwitch("second", "login");
      onStorage(new StorageEvent("storage", { key: switchKey }));
      if (end !== "cancel") {
        changeAccount();
        onStorage(new StorageEvent("storage", { key: revisionKey }));
      }
      shell.session.revalidate();
      await shell.session.align(false);
      expect((await shell.session.getAccount(true)).state).toBe("unavailable");
      expect(send).not.toHaveBeenCalled();
      expect(host.querySelector("#od-main-content")).toBeNull();
      change(state);
      store.removeItem(switchKey);
      onStorage(new StorageEvent("storage", { key: switchKey }));
      await shell.session.getAccount();
      expect(shell.session.snapshot().pair).toBe(state);
      expect(send.mock.calls.filter(([url]) => url === openProject)).toHaveLength(
        end === "cancel" ? 1 : 0,
      );
    } finally {
      root.unmount();
      close();
    }
  },
);

it("holds newly opened tabs until the host cancels and the session is checked again", async () => {
  const store = browserStorage("local");
  beginSwitch("first");
  const { send } = gateway("matched");
  const { shell, close } = boot();
  try {
    beginStartup(shell);
    shell.session.start();
    await shell.session.getAccount();
    expect(shell.session.snapshot().loading).toBe(true);
    expect(send).not.toHaveBeenCalled();
    store.removeItem(switchKey);
    shell.session.revalidate();
    await shell.session.getAccount();
    expect(shell.session.snapshot().pair).toBe("matched");
  } finally {
    close();
  }
});

it.each(["matched", "unavailable"])(
  "checks an abandoned host switch once at its deadline (%s)",
  async (state) => {
    vi.useFakeTimers();
    const { send } = gateway(state);
    const { shell, close } = boot();
    try {
      beginSwitch("first");
      await vi.advanceTimersByTimeAsync(10_000);
      shell.session.start();
      await vi.advanceTimersByTimeAsync(15_000);
      beginSwitch("replacement", "login");
      await vi.advanceTimersByTimeAsync(29_999);
      expect(send).not.toHaveBeenCalled();
      expect(shell.session.snapshot().loading).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(shell.session.snapshot().pair).toBe(state);
      expect(shell.session.snapshot().loading).toBe(false);
      expect(browserStorage("local").getItem(switchKey)).not.toBeNull();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(send.mock.calls.map(([url]) => url)).toEqual([
        "/motion/_shell/session",
        ...(state === "matched" ? ["/motion/_svc/motion-api/account/summary?refresh=true"] : []),
      ]);
    } finally {
      close();
      vi.useRealTimers();
    }
  },
);

it.each([
  ["non-JSON", null],
  ["unknown version", { v: 2 }],
  ["empty ID", { id: "" }],
  ["invalid source", { via: "logout" }],
  ["future", { at: Date.now() + 86_400_000 }],
  ["expired", { at: Date.now() - 30_000 }],
] as const)("preserves startup and preview handoff for a %s switch marker", async (_, fields) => {
  stubLocation(editor);
  const raw = fields
    ? JSON.stringify({ v: 1, id: "one", via: "login", at: Date.now(), ...fields })
    : "{";
  browserStorage("local").setItem(switchKey, raw);
  const { send } = gateway("matched");
  const { shell, close } = boot();
  try {
    beginStartup(shell);
    expect(send).toHaveBeenCalledOnce();
    await shell.session.getAccount();
    expect(shell.session.bindPreview?.()?.context.takeVerifiedPreview("42")?.projectId).toBe("42");
  } finally {
    takeSessionRequest(document);
    close();
  }
});

it("refuses an unbound preview before the pending switch event arrives", async () => {
  stubLocation(editor);
  gateway("matched");
  const { shell, close } = boot();
  try {
    await shell.session.getAccount();
    beginSwitch("pending");
    expect(shell.session.bindPreview?.()).toBeUndefined();
  } finally {
    close();
  }
});

it("allows a second account repair after a failed logout", async () => {
  const { send, change } = gateway("account_mismatch");
  const { shell, close } = boot();
  try {
    await shell.session.getAccount();
    send.mockImplementationOnce(async () => Response.json({ ok: false }, { status: 503 }));
    await shell.session.align(false);
    expect(shell.session.snapshot().pair).toBe("account_mismatch");
    expect(shell.session.snapshot().message).toContain("Could not sign out");
    change("matched");
    await shell.session.align(false);
    expect(send.mock.calls.filter(([url]) => url === "/motion/_svc/auth/logout")).toHaveLength(2);
    expect(shell.session.snapshot().pair).toBe("matched");
    expect(shell.session.snapshot().message).toBe("");
  } finally {
    close();
  }
});
