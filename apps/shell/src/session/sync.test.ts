// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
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
