// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { persistence } from "./session.fixture.ts";
import { sessionSync, type SessionChange } from "./sync.ts";

afterEach(() => vi.unstubAllGlobals());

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
