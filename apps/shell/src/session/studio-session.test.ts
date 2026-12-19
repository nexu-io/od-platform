// @vitest-environment happy-dom
import { shellFetch } from "@opendesignai/shell-sdk";
import { prepareRequest } from "../../../../registry/release.ts";
import { changeKey, optOut } from "./startup-session.ts";
import { createMountedSession } from "./mounted-session.ts";
import { bindGameDocument } from "./ogsd.ts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { studioGame, studioMotion, type StudioApp } from "../../../../registry/studio.ts";
import { browserStorage } from "../storage/persistence.ts";
import { createTracking } from "../tracking/tracking.ts";
import { createSession } from "./session.ts";
import { createMemoryStorage, signedInPayload, stubLocation } from "./session-browser.fixture.ts";

import { memoryStore, persistence } from "./session.fixture.ts";

const apps = [studioGame, studioMotion];
const sessions = new Set<ReturnType<typeof createSession>>();
const messages: unknown[] = [];
const channels = new Map<string, Set<EventTarget>>();
const event = (reason: string, source = "cloud") => ({
  type: "od-session-changed",
  source,
  reason,
});

function receive(data: unknown) {
  for (const channel of channels.get("od:session") ?? [])
    channel.dispatchEvent(new MessageEvent("message", { data }));
}

beforeEach(() => {
  browserStorage("local").clear();
  vi.stubGlobal(
    "BroadcastChannel",
    class extends EventTarget {
      readonly name: string;
      constructor(name: string) {
        super();
        this.name = name;
        const group = channels.get(name) ?? new Set();
        group.add(this);
        channels.set(name, group);
      }
      postMessage(data: unknown) {
        if (this.name === "od:session") messages.push(data);
      }
      close() {
        channels.get(this.name)?.delete(this);
      }
    },
  );
});

afterEach(() => {
  for (const session of sessions) session.dispose();
  sessions.clear();
  messages.length = 0;
  channels.clear();
});

function fixture(app = studioGame, enabled = true, storage = createMemoryStorage().storage) {
  const path = app.home + "projects?tab=a%2Bb#files";
  const { assigned } = stubLocation(path);
  const calls: string[] = [];
  type Identity = { id: string; appUserId: string | null };
  let user: Identity | undefined;
  let peer: Identity | undefined;
  let failure = "";
  const send = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    calls.push(url);
    if (failure && url.includes(failure)) throw new TypeError("offline");
    if (url.endsWith("/logout") && init?.method === "POST") return Response.json({ ok: true });
    if (url === studioGame.services.auth + "/me")
      return peer
        ? Response.json(signedInPayload({ user: peer, authMethod: "session_cookie" }))
        : new Response(null, { status: 401 });
    if (url.endsWith("/session"))
      return Response.json({ state: user ? "matched" : "motion_signed_out" });
    if (url.includes("/account/summary")) {
      const identity = url.startsWith(app.services.product + "/") ? user : (peer ?? user);
      return identity
        ? Response.json(signedInPayload({ user: identity }))
        : new Response(null, { status: 401 });
    }
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", send);
  const frames: HTMLIFrameElement[] = [];
  vi.spyOn(document.body, "appendChild").mockImplementation(((node: Node) => {
    if (node instanceof HTMLIFrameElement) {
      vi.spyOn(node, "remove");
      frames.push(node);
    }
    return node;
  }) as typeof document.body.appendChild);
  function open(studio: StudioApp | undefined = enabled ? app.studio : undefined) {
    const session = createSession({
      studio,
      ogsdGame: app === studioGame,
      mount: app === studioMotion ? app : undefined,
      product: app.services.product,
      auth: enabled ? app.services.auth : "/auth",
      pricing: undefined,
      locale: "en",
      storage,
      tracking: createTracking(undefined, storage),
      trackingProduct: () => app.studio,
      track: async () => undefined,
      href: () => location.pathname + location.search + location.hash,
      accountChanged() {},
    });
    sessions.add(session);
    session.start();
    return session;
  }
  return {
    path,
    assigned,
    calls,
    storage,
    frames,
    open,
    send,
    user(id: string, appUserId: string | null = "app-" + id) {
      user = id ? { id, appUserId } : undefined;
    },
    peer(id: string, appUserId: string | null) {
      peer = { id, appUserId };
    },
    fail(part: string) {
      failure = part;
    },
  };
}

function land(frame: HTMLIFrameElement, path: string, origin = location.origin) {
  Object.defineProperty(frame, "contentWindow", {
    configurable: true,
    value: { location: new URL(path, origin) },
  });
  frame.dispatchEvent(new Event("load"));
}

it.each(apps)("uses only the bound $studio login and exact same-origin completion", async (app) => {
  const f = fixture(app);
  const session = f.open();
  await vi.waitFor(() => expect(f.frames).toHaveLength(1), { timeout: 500 });
  const frame = f.frames[0]!;
  const url = new URL(frame.src);
  expect(url.pathname).toBe(app.services.auth + "/login");
  expect(url.searchParams.get("prompt")).toBe("none");
  const complete = app.services.auth + "/silent-complete";
  expect(url.searchParams.get("returnTo")).toBe(complete);
  const count = f.calls.length;
  land(frame, complete, "https://external.example");
  land(frame, "/auth/silent-complete");
  land(frame, (app === studioGame ? studioMotion : studioGame).services.auth + "/silent-complete");
  await Promise.resolve();
  expect(f.calls).toHaveLength(count);
  f.user("alice");
  land(frame, complete);
  expect((await session.getAccount()).state).toBe("signed-in");
  expect(messages).toEqual([event("login", "studio")]);
  expect(f.assigned).toEqual([]);
  session.requestSignIn();
  const login = new URL(f.assigned[0]!, location.origin);
  expect(login.pathname).toBe(app.services.auth + "/login");
  expect(login.searchParams.get("returnTo")).toBe(f.path);
});

function silentReturn(f: ReturnType<typeof fixture>, app: typeof studioGame, result = "miss") {
  const nonce = new URL(f.assigned[1]!, location.origin).searchParams.get("attempt");
  return app.home + "?od_studio_resume=silent&result=" + result + "&attempt=" + nonce;
}
function legacyReturn(f: ReturnType<typeof fixture>) {
  const target = new URL(f.assigned[0]!, location.origin);
  expect(target.pathname).toBe(studioGame.services.auth + "/legacy-handoff/start");
  return target.searchParams.get("returnTo")!;
}

it.each(apps)(
  "uses Game handoff once per tab, then top-level silent $studio login and restores a project",
  async (app) => {
    vi.useFakeTimers();
    const f = fixture(app);
    const path = app.home + "editor/demo?tab=a%2Bb#project/42";
    const replace = vi.spyOn(location, "replace").mockImplementation(() => {});
    async function visit(url: string) {
      history.replaceState(null, "", url);
      const session = f.open();
      const checking = session.getAccount();
      await tick();
      const frame = f.frames.at(-1);
      if (frame) land(frame, app.services.auth + "/silent-complete?od_sso=miss");
      await checking;
      session.dispose();
    }
    await visit(path);
    const back = legacyReturn(f);
    expect(back).toContain(app.home + "?od_studio_resume=legacy&attempt=");
    await visit(back + "&error=no_session#project/injected");
    expect(f.assigned).toHaveLength(2);
    const login = new URL(f.assigned[1]!, location.origin);
    expect(login.pathname).toBe(app.services.auth + "/login");
    expect(login.searchParams.get("prompt")).toBe("none");
    expect(login.searchParams.get("returnTo")).toBe(app.services.auth + "/silent-complete");
    expect(f.frames).toHaveLength(1);
    await visit(silentReturn(f, app));
    expect(replace).toHaveBeenCalledWith(location.origin + path);
    expect(f.storage.get("auth.studio-handoff", "session")).toBeNull();
    await visit(path);
    expect(f.assigned).toHaveLength(2);
    vi.advanceTimersByTime(600000);
    await visit(path);
    expect(f.assigned).toHaveLength(3);
  },
);
it("rechecks the Game session on a Motion return and retries network failures in place", async () => {
  vi.useFakeTimers();
  const f = fixture(studioMotion);
  history.replaceState(null, "", studioMotion.home + "editor?x=1#project/7");
  const first = f.open();
  await tick();
  land(f.frames[0]!, required);
  await tick();
  expect(f.frames).toHaveLength(1);
  expect(f.assigned[0]).toContain(studioGame.services.auth + "/legacy-handoff/start?");
  first.dispose();
  history.replaceState(null, "", legacyReturn(f));
  f.fail(studioGame.services.product + "/account/summary");
  const back = f.open();
  expect((await back.getAccount()).state).toBe("unavailable");
  expect(f.assigned).toHaveLength(1);
  f.fail("");
  f.peer("alice", "app-alice");
  await back.getAccount(true);
  expect(f.assigned[1]).toContain("prompt=none");
  back.dispose();
  history.replaceState(null, "", silentReturn(f, studioMotion, "complete"));
  const replace = vi.spyOn(location, "replace").mockImplementation(() => {});
  const send = f.send.getMockImplementation()!;
  f.send.mockImplementation(async (input, init) =>
    String(input).startsWith(studioGame.services.product + "/account/summary")
      ? new Response(null, { status: 401 })
      : send(input, init),
  );
  f.user("bob");
  const mismatch = f.open();
  expect((await mismatch.getAccount()).state).toBe("unavailable");
  expect(replace).not.toHaveBeenCalled();
  f.user("alice");
  await mismatch.getAccount(true);
  expect(replace).toHaveBeenCalledWith(
    location.origin + studioMotion.home + "editor?x=1#project/7",
  );
});
it.each(["retry", "peer", "legacy"])(
  "returns to the original project and retries only uncertain results (%s)",
  async (kind) => {
    vi.useFakeTimers();
    const f = fixture();
    const path = studioGame.home + "editor/demo#project/32";
    history.replaceState(null, "", path);
    const first = f.open();
    await tick();
    land(f.frames[0]!, studioGame.services.auth + "/silent-complete?od_sso=miss");
    await tick();
    first.dispose();
    history.replaceState(null, "", legacyReturn(f) + (kind === "legacy" ? "&error=network" : ""));
    const replace = vi.spyOn(location, "replace").mockImplementation(() => {});
    if (kind === "peer") f.peer("alice", "app-alice");
    const back = f.open();
    await back.getAccount();
    back.dispose();
    if (kind !== "legacy") {
      history.replaceState(
        null,
        "",
        silentReturn(f, studioGame, kind === "peer" ? "miss" : "retry"),
      );
      const silent = f.open();
      await silent.getAccount();
      silent.dispose();
    }
    expect(replace).toHaveBeenCalledWith(location.origin + path);
    history.replaceState(null, "", path);
    const project = f.open();
    expect((await project.getAccount()).state).toBe(kind === "peer" ? "signed-out" : "unavailable");
    expect(f.frames).toHaveLength(1);
    const recheck = project.getAccount(true);
    await tick();
    if (kind !== "peer")
      land(f.frames[1]!, studioGame.services.auth + "/silent-complete?od_sso=miss");
    expect((await recheck).state).toBe("signed-out");
    expect(f.frames).toHaveLength(kind !== "peer" ? 2 : 1);
  },
);
it("keeps a successful Game draft carry intact and skips a second login", async () => {
  vi.useFakeTimers();
  const f = fixture();
  const path = studioGame.home + "editor/demo";
  history.replaceState(null, "", path + "#project/7");
  const first = f.open();
  await tick();
  land(f.frames[0]!, studioGame.services.auth + "/silent-complete?od_sso=miss");
  await tick();
  first.dispose();
  history.replaceState(null, "", legacyReturn(f) + "#og_carry=draft");
  const replace = vi.spyOn(location, "replace").mockImplementation(() => {});
  f.user("alice");
  await f.open().getAccount();
  expect(replace).toHaveBeenCalledWith(location.origin + path + "#project/7&og_carry=draft");
  expect(f.assigned).toHaveLength(1);
  history.replaceState(null, "", path + "#project/7&og_carry=draft");
  f.user("bob");
  const changed = f.open();
  expect((await changed.getAccount()).state).toBe("unavailable");
  expect((await changed.getAccount(true)).state).toBe("unavailable");
  f.user("alice");
  f.peer("bob", "app-bob");
  expect((await changed.getAccount(true)).state).toBe("unavailable");
  f.peer("alice", "app-alice");
  expect((await changed.getAccount(true)).state).toBe("signed-in");
});
it.each(["timeout", "unknown", "network_error"])(
  "keeps a private project in place on %s",
  async (result) => {
    vi.useFakeTimers();
    const f = fixture(studioMotion);
    history.replaceState(null, "", studioMotion.home + "editor/demo#project/42");
    const account = f.open().getAccount();
    await tick();
    if (result === "timeout") await tick(5001);
    else land(f.frames[0]!, studioMotion.services.auth + "/silent-complete?od_sso=" + result);
    expect((await account).state).toBe("unavailable");
    expect(f.assigned).toEqual([]);
  },
);

it("does not navigate on a failed probe, storage failure or non-session handoff error", async () => {
  vi.useFakeTimers();
  const f = fixture();
  const session = f.open();
  await vi.advanceTimersByTimeAsync(1);
  f.fail("summary");
  await vi.advanceTimersByTimeAsync(5000);
  expect(session.snapshot().account.state).toBe("unavailable");
  expect(f.assigned).toEqual([]);
  f.fail("");
  f.user("recovered");
  expect((await session.getAccount(true)).state).toBe("signed-in");
  session.dispose();
  f.user("");
  history.replaceState(null, "", studioGame.home + "?error=network");
  const retry = f.open();
  await vi.advanceTimersByTimeAsync(5001);
  expect(retry.snapshot().account.state).toBe("unavailable");
  retry.dispose();
  history.replaceState(null, "", f.path);
  vi.spyOn(f.storage, "set").mockImplementation(() => {
    throw new Error("blocked");
  });
  f.open();
  await vi.advanceTimersByTimeAsync(5001);
  expect(f.assigned).toEqual([]);
});

it.each(apps)(
  "locks $studio and rechecks cloud changes without echoing or disclosing drafts",
  async (app) => {
    const f = fixture(app);
    f.user("alice");
    const session = f.open();
    await session.getAccount();
    const draft = { action: "create", returnTo: f.path, data: { instruction: "private" } };
    session.intents.save(draft);
    f.calls.length = 0;
    receive(event("logout", "studio"));
    receive(event("unknown"));
    receive({ ...event("switch"), type: "unknown" });
    expect(f.calls).toEqual([]);
    f.user("");
    receive(event("logout"));
    expect(session.snapshot().loading).toBe(true);
    await session.getAccount();
    expect(session.snapshot()).toMatchObject({
      account: { state: "reauth-required" },
      hasDraft: true,
    });
    expect(session.intents.read()).toBeNull();
    f.user("alice");
    receive(event("login"));
    await session.getAccount();
    expect(session.intents.read()?.intent).toEqual(draft);
    f.user("bob");
    receive(event("switch"));
    expect((await session.getAccount()).user?.id).toBe("bob");
    expect(session.intents.read()).toBeNull();
    expect(messages).toEqual([]);
    session.dispose();
    expect(channels.get("od:session")?.size).toBe(0);
  },
);

const logout = [studioGame.services.auth + "/logout", studioMotion.serviceBase + "/logout"];
it.each(apps)(
  "logs both products out in order from $studio and reports partial failure",
  async (app) => {
    const f = fixture(app);
    f.user("alice");
    const session = f.open();
    await session.getAccount();
    f.calls.length = 0;
    f.fail(logout[0]!);
    await session.signOut();
    expect(f.calls).toEqual(logout);
    expect(session.snapshot().message).toBe("Could not sign out. Please try again.");
    expect(messages).toEqual([]);
    f.fail("");
    f.calls.length = 0;
    await session.signOut();
    expect(f.calls).toEqual(logout);
    expect(session.snapshot().account.state).toBe("signed-out");
    expect(messages).toEqual([event("logout", "studio")]);
  },
);

it("announces a confirmed account switch without user identifiers", async () => {
  const f = fixture();
  f.user("alice");
  const session = f.open();
  await session.getAccount();
  session.requestSignIn();
  session.dispose();
  f.user("bob");
  await f.open().getAccount();
  expect(messages).toEqual([event("switch", "studio")]);
});

it("uses the regular Game silent and explicit login paths without a Studio channel", async () => {
  const f = fixture(studioGame, false);
  const session = f.open();
  await vi.waitFor(() => expect(f.frames).toHaveLength(1));
  const login = new URL(f.frames[0]!.src);
  expect(login.pathname).toBe("/auth/login");
  expect(login.searchParams.get("returnTo")).toBe("/auth/silent-complete");
  land(f.frames[0]!, "/auth/silent-complete");
  await session.getAccount();
  expect(f.assigned).toEqual([]);
  expect(channels.has("od:session")).toBe(false);
  session.requestSignIn();
  expect(f.assigned).toEqual([
    "/auth/login?returnTo=%2Fstudios%2Fgame&hook_id=header_signin&device_id=" +
      f.storage.get("device-id"),
  ]);
});

it("cancels Game reads and writes on cloud invalidation and gates new requests until verified", async () => {
  const f = fixture();
  f.user("alice");
  const session = f.open();
  bindGameDocument(session, document, false, true);
  try {
    await session.getAccount();
    const url = studioGame.serviceBase + "/games/demo";
    await shellFetch(url);
    await shellFetch(url, { method: "PUT" });
    const active = f.send.mock.calls.slice(-2).map(([, init]) => init?.signal);
    f.user("");
    receive(event("switch"));
    expect(active.map((signal) => signal?.aborted)).toEqual([true, true]);
    await session.getAccount();
    for (const method of ["GET", "POST"])
      await expect(shellFetch(url, { method })).rejects.toMatchObject({ name: "AbortError" });
  } finally {
    Reflect.deleteProperty(document, prepareRequest);
  }
});

it("uses the Game and Motion auth bindings when the mounted login changes host", () => {
  const f = fixture(studioMotion);
  const mounted = createMountedSession(
    studioMotion,
    f.storage,
    studioMotion.services.product,
    studioMotion.services.auth,
  );
  mounted.login(true, f.path);
  mounted.login(false, f.path);
  expect(f.assigned.map((href) => new URL(href, location.origin).pathname)).toEqual([
    "/studio/_api/game/auth/login",
    "/studio/_api/motion/auth/login",
  ]);
});

it("rechecks on a silent miss, waits for explicit Game login and announces a successful return once", async () => {
  vi.useFakeTimers();
  const f = fixture();
  const session = f.open();
  const first = session.getAccount();
  await vi.advanceTimersByTimeAsync(1);
  land(f.frames[0]!, studioGame.services.auth + "/silent-complete?od_sso=miss");
  await first;
  expect(f.calls.at(-1)).toBe(studioGame.serviceBase + "/account/summary?refresh=true");
  expect(f.assigned).toEqual([]);
  expect(session.requestSignIn({ mode: "guest", returnTo: f.path })).toBe(true);
  const login = new URL(f.assigned[0]!, location.origin);
  expect(login.pathname).toBe(studioGame.services.auth + "/login");
  expect(login.searchParams.get("returnTo")).toBe(f.path);
  session.dispose();
  f.user("alice");
  const returned = f.open();
  await returned.getAccount();
  await returned.getAccount(true);
  expect(messages).toEqual([event("login", "studio")]);
});

it("does not run a stale silent fallback after a cloud logout", async () => {
  vi.useFakeTimers();
  const f = fixture(studioMotion);
  const session = f.open();
  await vi.advanceTimersByTimeAsync(1);
  expect(f.frames).toHaveLength(1);
  receive(event("logout"));
  await vi.advanceTimersByTimeAsync(6000);
  expect(session.snapshot().account.state).toBe("signed-out");
  expect(f.assigned).toEqual([]);
  expect(messages).toEqual([]);
});

it.each([
  { outcome: 500, reason: "switch" },
  { outcome: 200, reason: "logout" },
  { outcome: 401, reason: "switch" },
  { outcome: 0, reason: "logout" },
])(
  "locks Game during a workspace POST and rechecks $reason after $outcome",
  async ({ outcome, reason }) => {
    const f = fixture();
    f.user("alice");
    const session = f.open();
    bindGameDocument(session, document, false, true);
    try {
      await session.getAccount();
      const url = studioGame.serviceBase + "/games/demo";
      await shellFetch(url);
      const active = f.send.mock.lastCall?.[1]?.signal;
      const post = Promise.withResolvers<Response>();
      f.send.mockImplementationOnce(() => post.promise);
      const switching = session.switchWorkspace("studio");
      expect(f.send.mock.lastCall?.[0]).toContain("/workspaces/switch");
      f.user(reason === "switch" ? "bob" : "");
      receive(event("login"));
      receive(event(reason));
      expect(active?.aborted).toBe(true);
      expect(session.snapshot()).toMatchObject({ loading: true, busy: true });
      await expect(shellFetch(url)).rejects.toMatchObject({ name: "AbortError" });
      await session.getAccount(true);
      expect(f.calls.filter((path) => path.includes("/summary"))).toHaveLength(1);
      if (outcome) post.resolve(new Response(null, { status: outcome }));
      else post.reject(new DOMException("deadline", "TimeoutError"));
      await switching;
      expect(f.calls.filter((path) => path.includes("/summary"))).toHaveLength(2);
      expect(session.snapshot()).toMatchObject({
        loading: false,
        busy: false,
        message: "",
        account: reason === "switch" ? { user: { id: "bob" } } : { state: "reauth-required" },
      });
      expect(messages).toEqual([]);
    } finally {
      Reflect.deleteProperty(document, prepareRequest);
    }
  },
);

it.each([0, 1])(
  "retains the Game logout retry across focus and visibility after failure %i",
  async (failed) => {
    const f = fixture();
    const focus = vi.spyOn(window, "addEventListener");
    const visible = vi.spyOn(document, "addEventListener");
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    f.user("alice");
    const session = f.open();
    await session.getAccount();
    for (const index of [0, 1])
      f.send.mockResolvedValueOnce(Response.json({ ok: index !== failed }));
    await session.signOut();
    if (failed === 1) f.user("");
    const pending = {
      pair: "logout_pending",
      message: "Could not sign out. Please try again.",
      busy: false,
      loading: false,
    };
    expect(session.snapshot()).toMatchObject(pending);
    for (const [listener, type] of [
      [focus, "focus"],
      [visible, "visibilitychange"],
    ] as const) {
      const handler = listener.mock.calls.find(([name]) => name === type)?.[1];
      if (typeof handler !== "function") throw new Error("Missing resume listener");
      handler(new Event(type));
      await session.getAccount(true);
      expect(session.snapshot()).toMatchObject(pending);
    }
    expect(session.requestSignIn()).toBe(false);
    expect(messages).toEqual([]);
    f.calls.length = 0;
    await session.signOut();
    expect(f.calls).toEqual(logout);
    expect(messages).toEqual([event("logout", "studio")]);
  },
);

it("releases an incomplete Game logout only after verifying a different account", async () => {
  const f = fixture();
  f.user("alice");
  const session = f.open();
  await session.getAccount();
  f.fail(logout[1]!);
  await session.signOut();
  receive(event("switch"));
  await session.getAccount();
  expect(session.snapshot().pair).toBe("logout_pending");
  f.user("bob");
  receive(event("switch"));
  expect((await session.getAccount()).user?.id).toBe("bob");
  expect(session.snapshot().pair).toBeUndefined();
  expect(messages).toEqual([]);
});

it.each(apps)("isolates restored $studio home drafts across account switches", async (app) => {
  const local = memoryStore();
  const storage = persistence(local);
  const f = fixture(app, true, storage);
  f.user("alice");
  const session = f.open();
  await session.getAccount();
  const legacy = "motion.home.draft.v1";
  async function restore(id: string) {
    session.intents.save({ action: "create", returnTo: f.path, data: { homeDraftSnapshot: id } });
    f.user("");
    receive(event("logout"));
    await session.getAccount();
    f.user(id);
    receive(event("login"));
    await session.getAccount();
    expect(storage.get("auth.home-draft")).toBe(id);
    expect(local.getItem(legacy)).toBe(id);
  }
  await restore("alice");
  f.user("bob");
  receive(event("switch"));
  await session.getAccount();
  expect(session.intents.read()).toBeNull();
  expect(storage.get("auth.home-draft")).toBeNull();
  expect(local.getItem(legacy)).toBeNull();
  await restore("bob");
  f.user("alice");
  receive(event("switch"));
  await session.getAccount();
  expect(storage.get("auth.home-draft")).toBe("alice");
  expect(local.getItem(legacy)).toBe("alice");
});

it.each(apps)("offers explicit $studio login when the tab cannot record a handoff", async (app) => {
  vi.useFakeTimers();
  const f = fixture(app);
  const write = f.storage.set;
  vi.spyOn(f.storage, "set").mockImplementation((key, ...args) => {
    if (key.includes("studio-handoff")) throw new DOMException("blocked", "QuotaExceededError");
    return write(key, ...args);
  });
  const session = f.open();
  const first = session.getAccount();
  await vi.advanceTimersByTimeAsync(1);
  land(f.frames[0]!, app.services.auth + "/silent-complete?od_sso=miss");
  expect((await first).state).toBe("signed-out");
  expect(f.assigned).toEqual([]);
  expect(session.requestSignIn()).toBe(true);
  expect(f.assigned[0]).toContain(app.services.auth + "/login?");
  expect(f.assigned[0]).not.toContain("prompt=");
});

it.each(apps)(
  "ignores extra fields on $studio cloud notices before touching session state",
  async (app) => {
    const f = fixture(app);
    f.user("alice");
    const session = f.open();
    await session.getAccount();
    f.calls.length = 0;
    receive({ ...event("logout"), token: "unexpected" });
    expect(f.storage.get("auth.silent-opt-out")).toBeNull();
    receive({ ...event("switch"), extra: true });
    expect(session.snapshot().loading).toBe(false);
    expect(f.calls).toEqual([]);
    expect(messages).toEqual([]);
  },
);

async function partialGameLogout() {
  const f = fixture();
  f.user("alice");
  const session = f.open();
  await session.getAccount();
  f.send.mockResolvedValueOnce(Response.json({ ok: false }));
  await session.signOut();
  expect(session.snapshot().pair).toBe("logout_pending");
  f.calls.length = 0;
  return { f, session };
}

it("freezes the old Game logout retry until a cloud switch is verified", async () => {
  const { f, session } = await partialGameLogout();
  const gate = Promise.withResolvers<Response>();
  f.send.mockImplementationOnce(() => gate.promise);
  receive(event("switch"));
  const probe = f.send.mock.lastCall?.[1]?.signal;
  const checking = session.getAccount();
  await session.signOut();
  expect(session.snapshot().loading).toBe(true);
  expect(probe?.aborted).toBe(false);
  expect(f.calls).toEqual([]);
  gate.resolve(Response.json(signedInPayload({ user: { id: "bob" } })));
  expect((await checking).user?.id).toBe("bob");
  expect(session.snapshot().pair).toBeUndefined();
  expect(messages).toEqual([]);
});

it.each([0, 1])(
  "rechecks a switch during Game logout POST %i without sending another logout",
  async (index) => {
    const f = fixture();
    f.user("alice");
    const session = f.open();
    await session.getAccount();
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<Response>();
    if (index === 1) f.send.mockResolvedValueOnce(Response.json({ ok: true }));
    f.send.mockImplementationOnce(() => {
      started.resolve();
      return gate.promise;
    });
    const leaving = session.signOut();
    await started.promise;
    expect(f.send.mock.lastCall?.[0]).toBe(logout[index]);
    f.user("bob");
    receive(event("switch"));
    receive(event("login"));
    gate.resolve(Response.json({ ok: index === 0 }));
    await leaving;
    expect(session.snapshot()).toMatchObject({
      account: { user: { id: "bob" } },
      busy: false,
      loading: false,
      pair: undefined,
    });
    expect(f.calls.filter((url) => url.includes("summary"))).toHaveLength(2);
    expect(f.calls.filter((url) => url.endsWith("/logout"))).toEqual([]);
    expect(messages).toEqual([]);
  },
);

it("keeps stale logout attempts blocked after an unavailable switch probe", async () => {
  const { f, session } = await partialGameLogout();
  f.fail("summary");
  receive(event("switch"));
  await session.getAccount();
  await session.signOut();
  expect(f.calls.filter((url) => url.endsWith("/logout"))).toEqual([]);
  expect(session.snapshot()).toMatchObject({ loading: false, pair: "unavailable" });
  f.fail("");
  await session.getAccount(true);
  expect(session.snapshot().pair).toBe("logout_pending");
  await session.signOut();
  expect(f.calls.slice(-2)).toEqual(logout);
});

it("keeps the Game logout lock on a peer workspace storage event", async () => {
  const listen = vi.spyOn(window, "addEventListener");
  const reload = vi.spyOn(location, "reload").mockImplementation(() => {});
  const { f, session } = await partialGameLogout();
  bindGameDocument(session, document, false, true);
  try {
    const handler = listen.mock.calls.findLast(([type]) => type === "storage")?.[1];
    if (typeof handler !== "function") throw new Error("Missing storage listener");
    f.send.mockResolvedValueOnce(
      Response.json(
        signedInPayload({
          user: { id: "alice" },
          activeWorkspace: { id: "other", name: "Other", role: "owner" },
        }),
      ),
    );
    handler(new StorageEvent("storage", { key: "om:account-change" }));
    expect(reload).not.toHaveBeenCalled();
    expect(session.snapshot().loading).toBe(true);
    await session.getAccount();
    expect(session.snapshot().pair).toBe("logout_pending");
    expect(messages).toEqual([]);
  } finally {
    Reflect.deleteProperty(document, prepareRequest);
  }
});

it.each(["alice", ""])(
  "preserves a Game logout retry on reload for %s until the account changes",
  async (id) => {
    const { f, session } = await partialGameLogout();
    session.dispose();
    f.user(id);
    vi.useFakeTimers();
    const reload = f.open();
    const checking = reload.getAccount();
    await vi.advanceTimersByTimeAsync(5001);
    await checking;
    expect(reload.snapshot()).toMatchObject({
      loading: false,
      pair: "logout_pending",
      message: "Could not sign out. Please try again.",
    });
    expect(f.frames).toEqual([]);
    expect(f.calls.filter((url) => url.endsWith("/logout"))).toEqual([]);
    reload.dispose();
    f.user("bob");
    const changed = f.open();
    expect((await changed.getAccount()).user?.id).toBe("bob");
    expect(changed.snapshot().pair).toBeUndefined();
    changed.dispose();
    f.user("alice");
    expect((await f.open().getAccount()).user?.id).toBe("alice");
    expect(messages).toEqual([]);
  },
);

it("clears the Game logout lock after both products confirm a retry", async () => {
  const { f, session } = await partialGameLogout();
  await session.signOut();
  expect(f.calls).toEqual(logout);
  session.dispose();
  const reload = f.open();
  expect((await reload.getAccount()).user?.id).toBe("alice");
  expect(reload.snapshot().pair).toBeUndefined();
});

async function partialMotionLogout() {
  const f = fixture(studioMotion);
  f.user("alice");
  const session = f.open();
  await session.getAccount();
  f.fail(logout[0]!);
  await session.signOut();
  f.fail("");
  expect(session.snapshot().pair).toBe("logout_pending");
  f.calls.length = 0;
  return { f, session };
}

it("freezes the Motion retry during a cloud switch and discards Alice's ticket for Bob", async () => {
  const { f, session } = await partialMotionLogout();
  const gate = Promise.withResolvers<Response>();
  f.user("bob");
  f.send.mockImplementationOnce(() => gate.promise);
  receive(event("switch"));
  const checking = session.getAccount();
  await session.signOut();
  expect(session.snapshot().loading).toBe(true);
  gate.resolve(Response.json(signedInPayload({ user: { id: "bob" } })));
  expect((await checking).user?.id).toBe("bob");
  expect(session.snapshot().pair).toBe("matched");
  expect(f.calls.filter((url) => url.endsWith("/logout"))).toEqual([]);
  expect(messages).toEqual([]);
});

it.each([0, 1])(
  "interrupts Motion logout at POST %i when cloud changes identity",
  async (index) => {
    const f = fixture(studioMotion);
    f.user("alice");
    const session = f.open();
    await session.getAccount();
    const gate = Promise.withResolvers<Response>();
    if (index === 1) f.send.mockResolvedValueOnce(Response.json({ ok: true }));
    const started = Promise.withResolvers<void>();
    f.send.mockImplementationOnce(() => {
      started.resolve();
      return gate.promise;
    });
    const leaving = session.signOut();
    await started.promise;
    const active = f.send.mock.lastCall;
    expect(active?.[0]).toBe(logout[index]);
    f.user("bob");
    receive(event("switch"));
    gate.resolve(Response.json({ ok: true }));
    await leaving;
    expect(active?.[1]?.signal?.aborted).toBe(true);
    expect(f.calls.filter((url) => url.endsWith("/logout"))).toEqual([]);
    expect(session.snapshot()).toMatchObject({ pair: "matched", account: { user: { id: "bob" } } });
    expect(messages).toEqual([]);
  },
);

it.each(apps)("retires the $studio retry when only the other product has Bob", async (app) => {
  const { f, session } =
    app === studioMotion ? await partialMotionLogout() : await partialGameLogout();
  f.user("");
  f.peer("bob", "app-bob");
  receive(event("switch"));
  await session.getAccount();
  expect(session.snapshot().account.state).toBe("reauth-required");
  expect(session.snapshot().pair).not.toBe("logout_pending");
  await session.signOut();
  expect(f.calls.filter((url) => url.endsWith("/logout"))).toEqual([]);
  expect(messages).toEqual([]);
});

it("keeps Motion locked across reload and unavailable probes until a safe retry", async () => {
  const { f, session } = await partialMotionLogout();
  session.dispose();
  f.fail(studioGame.services.product + "/account/summary");
  const reload = f.open();
  await reload.getAccount();
  await reload.signOut();
  expect(f.calls.filter((url) => url.endsWith("/logout"))).toEqual([]);
  expect(reload.snapshot().pair).toBe("unavailable");
  f.fail("");
  await reload.getAccount(true);
  expect(reload.snapshot().pair).toBe("logout_pending");
  await reload.signOut();
  expect(f.calls.slice(-2)).toEqual(logout);
  expect(messages).toEqual([event("logout", "studio")]);
});

it.each(apps)(
  "restores the $studio archive after quota recovers and the owner switches twice",
  async (app) => {
    const local = memoryStore();
    const storage = persistence(local);
    const home = "auth.home-draft";
    const legacy = "motion.home.draft.v1";
    const archive = home + ".alice";
    storage.set(archive, "important");
    const set = local.setItem;
    const block = vi.spyOn(local, "setItem").mockImplementation((key, value) => {
      if (key === legacy) throw new DOMException("full", "QuotaExceededError");
      set(key, value);
    });
    const f = fixture(app, true, storage);
    f.user("alice");
    const session = f.open();
    await session.getAccount();
    block.mockRestore();
    expect(storage.get(home)).toBeNull();
    expect(storage.get(home + "-owner")).toBeNull();
    expect(storage.get(archive)).toBe("important");
    await session.getAccount(true);
    expect(storage.get(home)).toBe("important");
    f.user("bob");
    receive(event("switch"));
    await session.getAccount();
    expect(storage.get(archive)).toBe("important");
    expect(local.getItem(legacy)).toBeNull();
    f.user("alice");
    receive(event("switch"));
    await session.getAccount();
    expect(local.getItem(legacy)).toBe("important");
    expect(storage.get(home)).toBe("important");
  },
);

it.each(apps)(
  "uses the common account when $studio and its peer have different local IDs",
  async (app) => {
    const f = fixture(app);
    f.user("alice");
    const peer = app === studioMotion ? studioGame : studioMotion;
    const send = f.send.getMockImplementation()!;
    let peerOwner = "common";
    f.send.mockImplementation((input, init) => {
      const path = String(input);
      if (!path.includes("/account/summary")) return send(input, init);
      const other = path.startsWith(peer.services.product + "/");
      return Promise.resolve(
        Response.json(
          signedInPayload({
            user: { id: other ? "peer" : "alice", appUserId: other ? peerOwner : "common" },
          }),
        ),
      );
    });
    const session = f.open();
    await session.getAccount();
    f.fail(logout[1]!);
    await session.signOut();
    receive(event("switch"));
    await session.getAccount();
    expect(session.snapshot().pair).toBe("logout_pending");
    peerOwner = "different";
    receive(event("switch"));
    await session.getAccount();
    expect(session.snapshot().pair).not.toBe("logout_pending");
    expect(f.calls.filter((url) => url.endsWith("/logout"))).toEqual(logout);
    expect(messages).toEqual([]);
  },
);

it("blocks a Game retry if Motion's summary and session disagree about sign-out", async () => {
  const { f, session } = await partialGameLogout();
  f.user("");
  const send = f.send.getMockImplementation()!;
  f.send.mockImplementation((input, init) =>
    String(input).endsWith("/session")
      ? Promise.resolve(Response.json({ state: "matched" }))
      : send(input, init),
  );
  receive(event("switch"));
  await session.getAccount();
  await session.signOut();
  expect(session.snapshot().pair).toBe("unavailable");
  expect(f.calls.filter((url) => url.endsWith("/logout"))).toEqual([]);
  expect(messages).toEqual([]);
});

it.each(apps)(
  "keeps an incomplete $studio logout read-only across focus and reload until the peer supplies its common ID",
  async (app) => {
    const f = fixture(app);
    f.user("alice");
    f.peer("peer-alice", null);
    const listen = vi.spyOn(window, "addEventListener");
    const session = f.open();
    await session.getAccount();
    f.fail(app === studioMotion ? logout[0]! : logout[1]!);
    await session.signOut();
    f.user("");
    f.fail("");
    f.calls.length = 0;
    const focus = listen.mock.calls.find(([name]) => name === "focus")?.[1];
    if (typeof focus !== "function") throw new Error("Missing focus listener");
    focus(new Event("focus"));
    await session.getAccount();
    expect(session.snapshot().pair).toBe("unavailable");
    await session.signOut();
    session.dispose();
    const reload = f.open();
    await reload.getAccount();
    expect(reload.snapshot().pair).toBe("unavailable");
    expect(reload.requestSignIn()).toBe(false);
    f.peer("peer-alice", "app-alice");
    await reload.getAccount(true);
    expect(reload.snapshot().pair).toBe("logout_pending");
    expect(f.calls.filter((url) => url.endsWith("/logout"))).toEqual([]);
    expect(messages).toEqual([]);
    await reload.signOut();
    expect(f.calls.slice(-2)).toEqual(logout);
    expect(messages).toEqual([event("logout", "studio")]);
  },
);

it.each(apps)(
  "blocks $studio logout when only the peer has a common ID despite matching local IDs",
  async (app) => {
    const f = fixture(app);
    f.user("alice", null);
    f.peer("alice", "app-bob");
    const session = f.open();
    await session.getAccount();
    f.fail("/logout");
    await session.signOut();
    f.fail("");
    f.user("");
    f.calls.length = 0;
    receive(event("switch"));
    await session.getAccount();
    await session.signOut();
    expect(session.snapshot().pair).toBe("unavailable");
    expect(f.calls.filter((url) => url.endsWith("/logout"))).toEqual([]);
    expect(messages).toEqual([]);
  },
);

it("retains a legacy Game logout record while Game is signed out and Motion alone has a common ID", async () => {
  const f = fixture();
  const key = "auth.studio-game-logout";
  f.storage.set(key, "game-alice", "session");
  f.storage.set("auth.silent-opt-out", "1");
  f.peer("motion-alice", "app-alice");
  const session = f.open();
  await session.getAccount();
  expect(f.storage.get(key, "session")).toBe("game-alice");
  expect(session.snapshot().pair).toBe("unavailable");
  f.user("game-bob");
  receive(event("switch"));
  expect((await session.getAccount()).user?.id).toBe("game-bob");
  expect(f.storage.get(key, "session")).toBeNull();
  expect(messages).toEqual([]);
});

const required = studioMotion.services.auth + "/silent-complete?od_sso=login_required";
const amr = studioGame.services.auth + "/amr-session";
const gameMe = studioGame.services.auth + "/me";
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

async function startAmr(manual = false) {
  vi.useFakeTimers();
  const f = fixture(studioMotion);
  f.peer("alice", "app-alice");
  if (manual) f.storage.set("auth.motion-login", "product", "session");
  const session = f.open();
  const checking = session.getAccount();
  await tick();
  land(f.frames[0]!, required);
  await tick();
  expect(f.calls).toEqual([
    studioMotion.serviceBase + "/session",
    studioMotion.serviceBase + "/session",
    gameMe,
  ]);
  expect(f.frames).toHaveLength(2);
  expect(f.frames[1]?.src).toBe(location.origin + amr + "/sync");
  expect(f.frames[1]?.hidden).toBe(true);
  return { ...f, checking, session };
}

async function retryManual() {
  const f = await startAmr(true);
  land(f.frames[1]!, amr + "/complete?result=ok");
  await tick();
  expect(f.storage.get("auth.motion-login", "session")).toBe("product");
  f.user("alice");
  return f;
}

it("accepts its own confirmation of a leftover product login after AMR recovery", async () => {
  const f = await retryManual();
  land(f.frames[2]!, studioMotion.services.auth + "/silent-complete");
  expect((await f.checking).state).toBe("signed-in");
  expect(f.session.snapshot().pair).toBe("matched");
  expect(f.storage.get("auth.motion-login", "session")).toBeNull();
  expect(browserStorage("local").getItem(changeKey)).toContain('"signedOut":false');
  expect(messages).toEqual([event("login", "studio")]);
  expect(f.assigned).toEqual([]);
});

it.each(["account", "logout", "notice"])(
  "rejects an external %s change during the final summary despite a local confirmation",
  async (change) => {
    const f = await retryManual();
    const send = f.send.getMockImplementation()!;
    f.send.mockImplementation(async (input, init) => {
      if (String(input).includes("/account/summary")) {
        const local = browserStorage("local");
        if (change === "account")
          local.setItem(changeKey, JSON.stringify({ revision: "peer", signedOut: false }));
        if (change === "logout") local.setItem(optOut, "1");
        if (change === "notice")
          f.storage.set("auth.sync", JSON.stringify({ type: "login", revision: "peer", at: 1 }));
      }
      return send(input, init);
    });
    land(f.frames[2]!, studioMotion.services.auth + "/silent-complete");
    expect((await f.checking).state).toBe("unavailable");
    expect(f.calls.at(-1)).toContain("/account/summary");
    expect(messages).toEqual([]);
  },
);

it("treats a readable same-origin sync 404 as skipped and removes both frames", async () => {
  const f = await startAmr();
  land(f.frames[1]!, amr + "/sync");
  expect((await f.checking).state).toBe("signed-out");
  expect(f.frames).toHaveLength(2);
  for (const frame of f.frames) expect(frame.remove).toHaveBeenCalledOnce();
  expect(f.assigned).toEqual([]);
  expect(f.session.requestSignIn()).toBe(true);
  expect(f.assigned[0]).toContain(studioMotion.services.auth + "/login?");
  expect(f.assigned[0]).not.toContain("prompt=none");
});

it("retries once after a cross-origin SecurityError and removes the retry at ten seconds", async () => {
  const f = await startAmr();
  Object.defineProperty(f.frames[1]!, "contentWindow", {
    configurable: true,
    value: {
      get location() {
        throw new DOMException("Blocked", "SecurityError");
      },
    },
  });
  f.frames[1]!.dispatchEvent(new Event("load"));
  await tick();
  expect(f.frames[1]!.remove).toHaveBeenCalledOnce();
  const retry = f.frames[2]!;
  expect(retry.src).toBe(f.frames[0]!.src);
  await tick(9999);
  expect(retry.remove).not.toHaveBeenCalled();
  await tick(1);
  expect((await f.checking).state).toBe("signed-out");
  expect(retry.remove).toHaveBeenCalledOnce();
  expect(f.frames).toHaveLength(3);
  expect(f.assigned).toEqual([]);
});

it.each([amr + "/complete?result=ok", "https://amr.example/console"])(
  "retries Motion once after the Game sync lands at %s and confirms the account",
  async (target) => {
    const f = await startAmr();
    land(f.frames[1]!, target);
    await tick();
    expect(f.frames[2]?.src).toBe(f.frames[0]?.src);
    expect(new URL(f.frames[2]!.src).searchParams.get("prompt")).toBe("none");
    f.user("alice");
    land(f.frames[2]!, studioMotion.services.auth + "/silent-complete");
    expect((await f.checking).user?.id).toBe("alice");
    expect(f.assigned).toEqual([]);
    expect(messages).toEqual([event("login", "studio")]);
  },
);

it.each(["skipped", "rejected", "unknown", "unavailable", ""])(
  "offers explicit Motion login without another redirect on sync result %s",
  async (result) => {
    const f = await startAmr();
    land(f.frames[1]!, amr + "/complete?result=" + result + "&od_sso=ok");
    expect((await f.checking).state).toBe("signed-out");
    expect(f.frames).toHaveLength(2);
    expect(f.assigned).toEqual([]);
    expect(f.session.snapshot().pair).toBe("motion_signed_out");
    expect(f.session.requestSignIn()).toBe(true);
  },
);

it("bounds sync to five seconds and never loops after another login_required", async () => {
  const f = await startAmr();
  land(f.frames[1]!, "about:blank");
  await tick(4999);
  expect(f.frames).toHaveLength(2);
  await tick(1);
  expect(f.frames).toHaveLength(3);
  land(f.frames[2]!, required);
  expect((await f.checking).state).toBe("signed-out");
  expect(f.assigned).toEqual([]);
  expect(f.frames).toHaveLength(3);
});

it("claims one sync per tab and session generation, even across remounts", async () => {
  const f = await startAmr();
  land(f.frames[1]!, amr + "/complete?result=skipped");
  await f.checking;
  f.session.dispose();
  f.storage.set("auth.sync", JSON.stringify({ type: "workspace", revision: "notice", at: 1 }));
  const same = f.open();
  await tick();
  land(f.frames[2]!, required);
  await same.getAccount();
  expect(f.frames).toHaveLength(3);
  expect(f.assigned).toEqual([]);
  same.dispose();
  browserStorage("local").setItem(changeKey, "next");
  f.open();
  await tick();
  land(f.frames[3]!, required);
  await tick();
  expect(f.frames[4]?.src).toBe(location.origin + amr + "/sync");
});

it.each(["signed-out", "offline", "invalid", "matched", "opt-out", "unwritable", "changed"])(
  "does not start sync after a %s check",
  async (state) => {
    vi.useFakeTimers();
    const f = fixture(studioMotion);
    const session = f.open();
    await tick();
    if (state !== "signed-out") f.peer("alice", "app-alice");
    if (state === "offline") f.fail(gameMe);
    if (state === "invalid") {
      f.send
        .mockResolvedValueOnce(Response.json({ state: "motion_signed_out" }))
        .mockResolvedValueOnce(Response.json({ authenticated: true }));
    }
    if (state === "matched") f.user("alice");
    if (state === "opt-out") browserStorage("local").setItem(optOut, "1");
    if (state === "changed") browserStorage("local").setItem(changeKey, "next");
    if (state === "unwritable")
      vi.spyOn(f.storage, "set").mockImplementation(() => {
        throw new Error("blocked");
      });
    land(f.frames[0]!, required);
    await session.getAccount();
    expect(f.frames).toHaveLength(1);
    expect(f.assigned).toHaveLength(state === "signed-out" ? 1 : 0);
    expect(f.send.mock.calls.some(([url]) => url === gameMe)).toBe(
      !["matched", "opt-out", "changed"].includes(state),
    );
  },
);

it.each(["logout", "change", "dispose", "opt-out"])("stops a pending sync on %s", async (state) => {
  const f = await startAmr();
  if (state === "logout") receive(event("logout"));
  if (state === "change") browserStorage("local").setItem(changeKey, "next");
  if (state === "dispose") f.session.dispose();
  if (state === "opt-out") f.storage.set("auth.silent-opt-out", "1");
  land(f.frames[1]!, amr + "/complete?result=ok");
  await f.checking;
  expect(f.frames).toHaveLength(2);
  expect(f.assigned).toEqual([]);
});

it.each(["login_required", "timeout", "cooldown", "no_session"])(
  "keeps Game guests on their deep link after %s",
  async (result) => {
    vi.useFakeTimers();
    const f = fixture();
    if (result === "cooldown" || result === "no_session")
      f.storage.set("auth.studio-handoff-at", String(Date.now()), "session");
    if (result === "no_session") {
      f.storage.set("auth.studio-handoff", studioGame.studio, "session");
      history.replaceState(null, "", f.path.replace("#", "&error=no_session#"));
    }
    const session = f.open();
    await tick();
    expect(f.assigned).toEqual([]);
    expect(f.frames).toHaveLength(1);
    if (result === "timeout") await tick(5001);
    else land(f.frames[0]!, studioGame.services.auth + "/silent-complete?od_sso=login_required");
    expect((await session.getAccount()).state).toBe("signed-out");
    expect(f.calls).not.toContain(gameMe);
    expect(f.assigned).toEqual([]);
    expect(location.pathname + location.search + location.hash).toBe(f.path);
    expect(f.storage.get("auth.studio-handoff", "session")).toBeNull();
    expect(messages).toEqual([]);
  },
);

it("does not recover Motion in a nested window", async () => {
  vi.useFakeTimers();
  const f = fixture(studioMotion);
  f.peer("alice", "app-alice");
  vi.stubGlobal("parent", {});
  const session = f.open();
  await session.getAccount();
  expect(f.frames).toHaveLength(0);
  expect(f.calls).not.toContain(gameMe);
});

it("limits Studio guests to anonymous Game discovery and play until the account changes", async () => {
  vi.useFakeTimers();
  const f = fixture();
  const session = f.open();
  bindGameDocument(session, document, false, true);
  try {
    await tick(5001);
    const api = studioGame.serviceBase;
    const locale = "/games/locales/" + "a".repeat(64) + ".json";
    for (const [method, path] of [
      ["GET", "/games"],
      ["GET", "/games/community-feed"],
      ["GET", locale],
      ["GET", "/games/demo/card?details=play"],
      ["GET", "/games/demo/preview-url?kind=template"],
      ["POST", "/games/random-trial"],
      ["POST", "/games/demo/play"],
    ] as const) {
      await shellFetch(api + path, { method, credentials: "include" });
      expect(f.send.mock.lastCall?.[1]).toMatchObject({ credentials: "omit", redirect: "error" });
    }
    const active = f.send.mock.lastCall?.[1]?.signal;
    for (const [method, path] of [
      ["GET", "/games/demo"],
      ["GET", locale + "?wrong"],
      ["GET", "/account/billing"],
      ["GET", "/games/demo/preview-url?kind=project"],
      ["POST", "/games/demo/reaction"],
      ["POST", "/games"],
    ] as const)
      await expect(shellFetch(api + path, { method })).rejects.toMatchObject({
        name: "AbortError",
      });
    f.user("alice");
    receive(event("login"));
    expect(active?.aborted).toBe(true);
    expect((await session.getAccount()).state).toBe("signed-in");
  } finally {
    Reflect.deleteProperty(document, prepareRequest);
  }
});

it.each(["timeout", "login_required", "no_session"])(
  "keeps a confirmed Motion guest on the public page after %s",
  async (result) => {
    vi.useFakeTimers();
    const f = fixture(studioMotion);
    const search = result === "login_required" ? "?templates=1" : "?from=studio";
    const path = studioMotion.home + search + "#templates";
    history.replaceState(
      null,
      "",
      path.replace("#", result === "no_session" ? "&error=no_session#" : "#"),
    );
    const session = f.open();
    const checking = session.getAccount();
    await tick();
    if (result === "login_required") land(f.frames[0]!, required);
    else await tick(5001);
    expect(await checking).toEqual({ state: "signed-out", guestMode: true });
    expect(f.assigned).toEqual([]);
    expect(location.search).toBe(search);
    const changed = vi.fn<() => void>();
    session.subscribe(changed);
    expect(await session.reportAuthFailure({ status: 401, code: "motion_signed_out" })).toEqual({
      handled: true,
      kind: "auth_required",
      sessionExpired: false,
    });
    expect(changed).not.toHaveBeenCalled();
    expect(session.requestSignIn()).toBe(true);
    const login = new URL(f.assigned[0]!, location.origin);
    expect(login.pathname).toBe(studioMotion.services.auth + "/login");
    expect(login.searchParams.get("returnTo")).toBe(path);
    expect(login.searchParams.has("prompt")).toBe(false);
  },
);

it("replaces a Motion guest on sign-in and restores guest mode only after confirmed logout", async () => {
  const f = fixture(studioMotion);
  history.replaceState(null, "", studioMotion.mountBase);
  f.storage.set("auth.silent-opt-out", "1");
  const session = f.open();
  expect(await session.getAccount()).toEqual({ state: "signed-out", guestMode: true });
  f.user("alice");
  const account = await session.getAccount(true);
  expect(account.state).toBe("signed-in");
  expect(account.guestMode).not.toBe(true);
  f.fail(logout[0]!);
  await session.signOut();
  expect(session.snapshot().pair).toBe("logout_pending");
  f.fail("");
  await session.signOut();
  expect(session.snapshot()).toMatchObject({
    pair: "motion_signed_out",
    account: { state: "signed-out", guestMode: true },
  });
});

it("allows explicit sign-in on a different project after interrupting a handoff", async () => {
  vi.useFakeTimers();
  const f = fixture();
  for (const id of ["first", "second"]) {
    history.replaceState(null, "", studioGame.home + "editor/" + id);
    const current = f.open();
    const reading = current.getAccount();
    await tick();
    land(f.frames.at(-1)!, studioGame.services.auth + "/silent-complete?od_sso=miss");
    await reading;
    current.dispose();
  }
  expect(f.assigned).toHaveLength(1);
  const session = f.open();
  const checking = session.getAccount();
  await tick();
  land(f.frames.at(-1)!, studioGame.services.auth + "/silent-complete?od_sso=miss");
  expect((await checking).state).toBe("signed-out");
  expect(session.requestSignIn()).toBe(true);
  expect(f.assigned[1]).toContain(studioGame.services.auth + "/login?");
});
