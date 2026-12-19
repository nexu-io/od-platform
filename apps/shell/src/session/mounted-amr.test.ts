// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { motionMount } from "../../../../registry/shell-mount.ts";
import { browserStorage } from "../storage/persistence.ts";
import { createMountedSession } from "./mounted-session.ts";
import { createMemoryStorage } from "./session-browser.fixture.ts";
import { changeKey, optOut } from "./startup-session.ts";

const motionAuth = motionMount.servicePrefix + "/auth";
const silent = motionAuth + "/silent-complete";
const required = silent + "?od_sso=login_required";
const base = "/auth/amr-session";
const complete = base + "/complete?result=";
const signedOut = "motion_signed_out";

beforeEach(() => {
  browserStorage("local").clear();
  vi.useFakeTimers();
});

const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

function scenario(auth = motionAuth) {
  const failOn = new Set<string>();
  const { storage } = createMemoryStorage({ failOn });
  const mount = {
    ...motionMount,
    serviceBase: motionMount.servicePrefix,
    exitOrigin: location.origin,
  };
  const session = createMountedSession(mount, storage, "/motion/_svc/motion-api", auth);
  const controller = new AbortController();
  let state = signedOut;
  const send = vi.fn<typeof fetch>(async () => Response.json({ state }));
  vi.stubGlobal("fetch", send);
  const frames: HTMLIFrameElement[] = [];
  vi.spyOn(document.body, "appendChild").mockImplementation(((node: Node) => {
    if (node instanceof HTMLIFrameElement) {
      frames.push(node);
      vi.spyOn(node, "remove");
    }
    return node;
  }) as typeof document.body.appendChild);
  const load = async (path: string) => {
    const frame = frames.at(-1)!;
    Object.defineProperty(frame, "contentWindow", {
      configurable: true,
      value: {
        get location() {
          if (path === "blocked") throw new DOMException("Blocked", "SecurityError");
          return new URL(path, location.origin);
        },
      },
    });
    frame.dispatchEvent(new Event("load"));
    await tick();
  };
  return {
    frames,
    load,
    storage,
    failOn,
    send,
    controller,
    change(next: string) {
      state = next;
    },
    switchAccount: () => session.align(false, controller.signal),
    verify: (initial = false, live = false) => session.verify(controller.signal, live, initial),
  };
}

async function startSync() {
  const run = scenario();
  const checking = run.verify();
  await tick();
  await run.load(required);
  expect(run.send).toHaveBeenCalledTimes(2);
  expect(run.frames).toHaveLength(2);
  expect(run.frames[1]?.src).toBe(location.origin + base + "/sync");
  expect(run.frames[1]?.hidden).toBe(true);
  return { ...run, checking };
}

it.each(["skipped", "unavailable", "rejected", "unknown", ""])(
  "keeps the Motion sign-in card without retrying after result=%s",
  async (result) => {
    const { frames, load, checking } = await startSync();
    await load(complete + result);
    expect(await checking).toBe(signedOut);
    expect(frames).toHaveLength(2);
    expect(frames[1]?.remove).toHaveBeenCalledOnce();
  },
);

it.each([
  ["ok", "skipped", 3],
  ["skipped", "ok", 2],
] as const)(
  "reads only result=%s and ignores other completion parameters",
  async (result, other, count) => {
    const { frames, load, checking } = await startSync();
    await load(base + "/complete?od_sso=" + other + "&result=" + result + "&status=" + other);
    expect(frames).toHaveLength(count);
    if (result === "ok") await load(required);
    expect(await checking).toBe(signedOut);
  },
);

it.each([base + "/sync", "/different?result=ok"])(
  "treats the readable same-origin 404 or unexpected landing %s as skipped",
  async (path) => {
    const { frames, load, checking } = await startSync();
    await load(path);
    expect(await checking).toBe(signedOut);
    expect(frames).toHaveLength(2);
  },
);

it.each([complete + "ok", "blocked", "https://amr.example/"])(
  "removes the sync frame and retries prompt=none after %s",
  async (path) => {
    const { frames, load, checking, change, send } = await startSync();
    await load(path);
    expect(frames[1]?.remove).toHaveBeenCalledOnce();
    expect(frames).toHaveLength(3);
    expect(frames[2]?.src).toBe(frames[0]?.src);
    expect(new URL(frames[2]!.src).searchParams.get("prompt")).toBe("none");
    change("matched");
    await load(silent);
    expect(await checking).toBe("matched");
    expect(send).toHaveBeenCalledTimes(3);
  },
);

it("waits at most 5s for sync and 10s for the only retry", async () => {
  const { frames, checking, load } = await startSync();
  await load("about:blank");
  await tick(4999);
  expect(frames).toHaveLength(2);
  await tick(1);
  expect(frames[1]?.remove).toHaveBeenCalledOnce();
  expect(frames).toHaveLength(3);
  await tick(9999);
  expect(frames[2]?.remove).not.toHaveBeenCalled();
  await tick(1);
  expect(await checking).toBe(signedOut);
  expect(frames[2]?.remove).toHaveBeenCalledOnce();
  expect(frames).toHaveLength(3);
});

it("does not sync on miss, including after an unreadable silent redirect", async () => {
  const { verify, frames, load } = scenario();
  const checking = verify();
  await tick();
  await load("blocked");
  expect(frames[0]?.remove).not.toHaveBeenCalled();
  await load(silent + "?od_sso=miss");
  expect(await checking).toBe("continue");
  expect(frames).toHaveLength(1);
});

it.each(["timeout", "login_required"])(
  "never syncs after a timeout followed by %s",
  async (second) => {
    const { verify, frames, load } = scenario();
    const checking = verify();
    await tick(15_000);
    expect(frames[1]?.src).toBe(frames[0]?.src);
    if (second === "timeout") await tick(15_000);
    else await load(required);
    expect(await checking).toBe(second === "timeout" ? "retry" : signedOut);
    expect(frames).toHaveLength(2);
  },
);

it.each(["matched", "game_signed_out", "account_mismatch", "workspace_mismatch", "unavailable"])(
  "skips sync when the pair check changes to %s",
  async (state) => {
    const { verify, frames, load, change } = scenario();
    const checking = verify();
    await tick();
    change(state);
    await load(required);
    expect(await checking).toBe(state);
    expect(frames).toHaveLength(1);
  },
);

it("respects explicit sign-out before starting silent login", async () => {
  browserStorage("local").setItem(optOut, "1");
  const { verify, frames } = scenario();
  expect(await verify()).toBe(signedOut);
  expect(frames).toHaveLength(0);
});

it("keeps the requested switch probe but skips AMR recovery after explicit sign-out", async () => {
  const store = browserStorage("local");
  store.setItem(optOut, "1");
  const { change, verify, switchAccount, send, frames, load, storage } = scenario();
  change("account_mismatch");
  expect(await verify()).toBe("account_mismatch");
  send.mockResolvedValueOnce(Response.json({ ok: true, state: signedOut }));
  expect(await switchAccount()).toBe(true);
  change(signedOut);
  const checking = verify();
  await tick();
  const login = new URL(frames[0]!.src);
  expect(login.pathname).toBe(motionAuth + "/login");
  expect(login.searchParams.get("prompt")).toBe("none");
  await load(required);
  expect(frames).toHaveLength(1);
  expect(await checking).toBe(signedOut);
  expect(store.getItem(optOut)).toBe("1");
  expect(storage.get("auth.motion-amr-attempt", "session")).toBeNull();
});

it("starts neither silent login nor AMR recovery inside a child frame", async () => {
  vi.stubGlobal("parent", {});
  expect(window.parent).not.toBe(window);
  const { verify, frames } = scenario();
  expect(await verify()).toBe(signedOut);
  expect(frames).toHaveLength(0);
});

it("claims sync once per tab generation even when Motion permits another attempt", async () => {
  const { checking, frames, storage, verify, load } = await startSync();
  await load(complete + "ok");
  await load(required);
  expect(await checking).toBe(signedOut);
  expect(frames).toHaveLength(3);
  storage.remove("auth.motion-attempt", "session");
  const again = verify();
  await tick();
  await load(required);
  expect(await again).toBe(signedOut);
  expect(frames).toHaveLength(4);
  browserStorage("local").setItem(changeKey, "next");
  const next = verify();
  await tick();
  await load(required);
  expect(frames[5]?.src).toBe(location.origin + base + "/sync");
  await load(complete + "skipped");
  expect(await next).toBe(signedOut);
});

it.each(["abort", "sign-out", "revision"])("stops a pending sync on %s", async (reason) => {
  const { checking, controller, frames, load } = await startSync();
  if (reason === "abort") controller.abort();
  else {
    browserStorage("local").setItem(reason === "sign-out" ? optOut : changeKey, "1");
    await load(complete + "ok");
  }
  expect(await checking).toBe("unavailable");
  expect(frames).toHaveLength(2);
  expect(frames[1]?.remove).toHaveBeenCalledOnce();
});

it("resolves the host endpoint from a configured auth prefix", async () => {
  const { verify, frames, load } = scenario("/custom/auth/");
  const checking = verify();
  await tick();
  await load(required);
  expect(frames[1]?.src).toBe(location.origin + "/custom/auth/amr-session/sync");
  await load("/custom/auth/amr-session/complete?result=skipped");
  expect(await checking).toBe(signedOut);
});

it("skips sync when it cannot persist the generation claim", async () => {
  const { verify, frames, load, failOn } = scenario();
  const checking = verify();
  await tick();
  failOn.add("set:session");
  await load(required);
  expect(await checking).toBe(signedOut);
  expect(frames).toHaveLength(1);
});

it("does not accept a retry across an account change", async () => {
  const { checking, load, send, change } = await startSync();
  await load(complete + "ok");
  change("matched");
  browserStorage("local").setItem(changeKey, "next");
  await load(silent);
  expect(await checking).toBe("unavailable");
  expect(send).toHaveBeenCalledTimes(2);
});

const switchable = { state: "workspace_mismatch", canSwitchWorkspace: true };
const switchPath = "/motion/_svc/motion-api/account/workspaces/switch";

async function beginAccountSwitch(run: ReturnType<typeof scenario>) {
  run.change("account_mismatch");
  expect(await run.verify()).toBe("account_mismatch");
  run.send.mockResolvedValueOnce(Response.json({ ok: true, state: signedOut }));
  expect(await run.switchAccount()).toBe(true);
  run.change(signedOut);
}

it.each(["account switch", "AMR recovery", "silent sign-in"])(
  "aligns a different default workspace once after %s and rechecks before admitting Motion",
  async (flow) => {
    const run = scenario();
    const { send, verify, load, frames } = run;
    if (flow === "account switch") await beginAccountSwitch(run);
    const checking = verify();
    await tick();
    if (flow === "AMR recovery") {
      await load(required);
      await load(complete + "ok");
    }
    send.mockClear();
    send
      .mockResolvedValueOnce(Response.json(switchable))
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ state: "matched" }));
    await load(silent);
    expect(await checking).toBe("matched");
    expect(send.mock.calls.map(([url]) => url)).toEqual([
      "/motion/_shell/session",
      switchPath,
      "/motion/_shell/session",
    ]);
    expect(frames).toHaveLength(flow === "AMR recovery" ? 3 : 1);
  },
);

it.each(["sign-out", "revision", "abort"])(
  "drops a workspace switch interrupted by %s",
  async (reason) => {
    const { verify, send, controller } = scenario();
    const pending = Promise.withResolvers<Response>();
    send
      .mockResolvedValueOnce(Response.json(switchable))
      .mockImplementationOnce(() => pending.promise);
    const checking = verify(true);
    await tick();
    expect(send.mock.lastCall?.[0]).toBe(switchPath);
    if (reason === "abort") controller.abort();
    else browserStorage("local").setItem(reason === "sign-out" ? optOut : changeKey, "1");
    pending.resolve(Response.json({ ok: true }));
    expect(await checking).toBe("unavailable");
    expect(send).toHaveBeenCalledTimes(2);
  },
);

it.each(["live", "frame", "opt-out", "recheck"])("does not realign during %s", async (reason) => {
  const { send, verify } = scenario();
  if (reason === "frame") vi.stubGlobal("parent", {});
  if (reason === "opt-out") browserStorage("local").setItem(optOut, "1");
  send.mockResolvedValueOnce(Response.json(switchable));
  expect(await verify(reason !== "recheck", reason === "live")).toBe("workspace_mismatch");
  expect(send).toHaveBeenCalledOnce();
});

it("does not repeat a rejected switch on a background check", async () => {
  const { send, verify } = scenario();
  send
    .mockResolvedValueOnce(Response.json(switchable))
    .mockResolvedValueOnce(Response.json({ state: "workspace_mismatch" }, { status: 403 }))
    .mockImplementation(async () => Response.json(switchable));
  expect(await verify(true)).toBe("workspace_mismatch");
  expect(await verify()).toBe("workspace_mismatch");
  expect(send.mock.calls.map(([url]) => url)).toEqual([
    "/motion/_shell/session",
    switchPath,
    "/motion/_shell/session",
    "/motion/_shell/session",
  ]);
});

it.each(["workspace_mismatch", "account_mismatch"])(
  "offers explicit login if silent account repair returns the same %s",
  async (state) => {
    const run = scenario();
    await beginAccountSwitch(run);
    const checking = run.verify();
    await tick();
    run.change(state);
    await run.load(silent);
    expect(await checking).toBe("choose_account");
    expect(browserStorage("local").getItem(changeKey)).toBeNull();
  },
);

it("announces the repaired workspace once after an explicit Motion login", async () => {
  const { verify, send, storage } = scenario();
  storage.set("auth.motion-login", "product", "session");
  send
    .mockResolvedValueOnce(Response.json(switchable))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockImplementation(async () => Response.json({ state: "matched" }));
  expect(await verify(true)).toBe("matched");
  const notice = browserStorage("local").getItem(changeKey);
  expect(JSON.parse(notice!)).toMatchObject({ signedOut: false });
  expect(await verify(false, true)).toBe("matched");
  expect(browserStorage("local").getItem(changeKey)).toBe(notice);
});
