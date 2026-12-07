// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { persistence } from "./session.fixture.ts";
import { intentGeneration, sessionSync, type SessionChange } from "./sync.ts";

afterEach(() => vi.unstubAllGlobals());

it("uses peer broadcasts when the saved notice is malformed and the logout marker is unreadable", () => {
  const channel = new EventTarget();
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      addEventListener = channel.addEventListener.bind(channel);
      postMessage() {}
    },
  );
  const storage = {
    ...persistence(),
    get(key: string) {
      if (key === "auth.sync") return "{";
      if (key === "auth.logout-sync") throw new Error("storage is blocked");
      return null;
    },
  };
  const onChange = vi.fn<(type: SessionChange) => void>();
  expect(intentGeneration(storage)).toBeUndefined();
  sessionSync(storage, onChange).start();
  expect(onChange).not.toHaveBeenCalled();
  channel.dispatchEvent(
    new MessageEvent("message", { data: { type: "login", revision: "next", at: 11 } }),
  );
  expect(onChange).toHaveBeenCalledExactlyOnceWith("login");
});

it("accepts a login broadcast before the tab can read its persisted revision", () => {
  const channel = new EventTarget();
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      addEventListener = channel.addEventListener.bind(channel);
      postMessage() {}
    },
  );
  const previous = { type: "logout", revision: "previous", at: 10 };
  const onChange = vi.fn<(type: SessionChange) => void>();
  const sync = sessionSync(
    {
      get: (key) => (key === "auth.sync" ? JSON.stringify(previous) : null),
      set() {},
      remove() {},
    },
    onChange,
  );

  sync.start();
  channel.dispatchEvent(
    new MessageEvent("message", {
      data: { type: "login", revision: "next", at: 11 },
    }),
  );

  expect(onChange).toHaveBeenCalledExactlyOnceWith("login");
});

it("accepts a successor from a modern peer while its storage write is still propagating", () => {
  const channel = new EventTarget();
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      addEventListener = channel.addEventListener.bind(channel);
      postMessage() {}
    },
  );
  const storage = persistence();
  const producer = sessionSync(storage, () => {});
  producer.publish("logout");
  const previous = storage.get("auth.sync");
  const onChange = vi.fn<(type: SessionChange) => void>();
  sessionSync(storage, onChange).start();
  producer.publish("login");
  const login = JSON.parse(storage.get("auth.sync") ?? "null") as unknown;
  storage.set("auth.sync", previous ?? "");
  channel.dispatchEvent(new MessageEvent("message", { data: login }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith("login");
});

it("applies a stored peer logout before revalidation on window focus", () => {
  const storage = persistence();
  const listen = vi.spyOn(window, "addEventListener");
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const received: string[] = [];
  const sync = sessionSync(
    storage,
    (type) => received.push(type),
    undefined,
    () => received.push("visible"),
  );
  sync.start();
  sessionSync(storage, () => {}).publish("logout");

  const onFocus = listen.mock.calls.find(([type]) => type === "focus")?.[1];
  if (typeof onFocus !== "function") throw new Error("Missing focus listener");
  onFocus(new Event("focus"));

  expect(received).toEqual(["logout", "visible"]);
  vi.restoreAllMocks();
});
