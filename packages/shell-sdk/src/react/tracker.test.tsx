// @vitest-environment happy-dom
import {
  hostErr,
  hostOk,
  type CapabilityHandler,
  type HostErrorCode,
  type UniversalHostBridge,
} from "@opendesignai/contracts";
import { createFakeHost } from "@opendesignai/contracts/testing";
import { useEffect } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { createTracker } from "./index.ts";
import { render, settle } from "./render.fixture.ts";

type Events = {
  ui_click: { page_name: "home" | "explore"; element: string; option?: string };
  page_view: { page_name: "home" | "explore"; embedded?: boolean };
};

const failing =
  (code: HostErrorCode): CapabilityHandler =>
  () =>
    hostErr(code, code);
/** A fake shell whose tracking@1 answers with `handlers`, or without tracking@1 at all. */
const shellWith = (handlers: Record<string, CapabilityHandler> | "no tracking") =>
  handlers === "no tracking"
    ? createFakeHost({ product: "acme", capabilities: [] })
    : createFakeHost({ product: "acme", handlers: { "tracking@1": handlers } });

/** The receipt for one page_view, sent to a shell whose tracking@1 `track` is `track`. */
async function receipt(track: CapabilityHandler | "no tracking") {
  const tracker = createTracker<Events>();
  tracker.connect(shellWith(track === "no tracking" ? track : { track }).context());
  return tracker.track("page_view", { page_name: "explore" });
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("track (trackMotion)", () => {
  it("sends the event through tracking@1; the shell adds the product id", async () => {
    const host = createFakeHost({ product: "acme", trackingProduct: "acme-web" });
    const tracker = createTracker<Events>();
    const disconnect = tracker.connect(host.context());
    await expect(
      tracker.track("ui_click", { page_name: "home", element: "recent_session" }),
    ).resolves.toBe("queued");
    expect(host.state.tracked).toEqual([
      {
        event: "ui_click",
        properties: { page_name: "home", element: "recent_session" },
        product: "acme-web",
      },
    ]);
    disconnect();
  });

  it("maps the shell's answers to receipts", async () => {
    await expect(receipt(() => hostOk({ accepted: false }))).resolves.toBe("disabled");
    await expect(receipt(failing("INVALID_PARAMS"))).resolves.toBe("invalid");
    await expect(receipt(failing("CONFLICT"))).resolves.toBe("duplicate");
    await expect(receipt(failing("BUSY"))).resolves.toBe("full");
    await expect(receipt(failing("QUOTA_EXCEEDED"))).resolves.toBe("full");
    await expect(receipt(failing("INTERNAL_ERROR"))).resolves.toBe("config_unavailable");
    await expect(receipt("no tracking")).resolves.toBe("config_unavailable");
  });

  it("answers invalid for properties that are not JSON, without throwing", async () => {
    const host = createFakeHost({ product: "acme" });
    const tracker = createTracker<Record<string, object>>();
    tracker.connect(host.context());
    await expect(tracker.track("x", { when: new Date() })).resolves.toBe("invalid");
    expect(host.state.tracked).toEqual([]);
  });

  it("resolves config_unavailable before connect, after disconnect, and if the bridge throws", async () => {
    const tracker = createTracker<Events>();
    await expect(tracker.track("page_view", { page_name: "home" })).resolves.toBe(
      "config_unavailable",
    );
    const host = createFakeHost({ product: "acme" });
    const first = tracker.connect(host.context());
    const second = tracker.connect(host.context());
    first(); // an older connection's disconnect leaves the newer one alone
    await expect(tracker.track("page_view", { page_name: "home" })).resolves.toBe("queued");
    second();
    await expect(tracker.track("page_view", { page_name: "home" })).resolves.toBe(
      "config_unavailable",
    );
    const broken: UniversalHostBridge = {
      ...host.bridge,
      invoke: () => {
        throw new Error("broken bridge");
      },
    };
    tracker.connect({ bridge: broken });
    await expect(tracker.track("page_view", { page_name: "home" })).resolves.toBe(
      "config_unavailable",
    );
  });
});

describe("send", () => {
  it("returns nothing, sends the event and never throws", async () => {
    const host = createFakeHost({ product: "acme" });
    const { connect, send } = createTracker<Events>();
    expect(send("page_view", { page_name: "home" })).toBeUndefined(); // not connected yet
    connect(host.context());
    expect(send("ui_click", { page_name: "explore", element: "open_skills" })).toBeUndefined();
    await settle();
    expect(host.state.tracked.map((event) => event.event)).toEqual(["ui_click"]);
  });
});

describe("flush (flushMotionTracking)", () => {
  it("asks the shell to send queued events and maps its answer", async () => {
    const flush = async (handler?: CapabilityHandler | "no tracking") => {
      const host = shellWith(
        handler === undefined || handler === "no tracking" ? (handler ?? {}) : { flush: handler },
      );
      const tracker = createTracker<Events>();
      tracker.connect(host.context());
      const answer = await tracker.flush();
      return {
        receipt: answer,
        calls: host.calls.map((call) => call.kind === "invoke" && call.method),
      };
    };
    await expect(flush()).resolves.toEqual({ receipt: "accepted", calls: ["flush"] });
    expect((await flush(failing("BUSY"))).receipt).toBe("retry");
    expect((await flush(failing("TIMEOUT"))).receipt).toBe("retry");
    expect((await flush(failing("INTERNAL_ERROR"))).receipt).toBe("drop");
    expect((await flush("no tracking")).receipt).toBe("disabled");
    await expect(createTracker<Events>().flush()).resolves.toBe("disabled");
  });
});

describe("in a rendered product", () => {
  it("works destructured, from effects and event handlers", async () => {
    const host = createFakeHost({ product: "acme" });
    const { connect, track, send, flush } = createTracker<Events>();
    const disconnect = connect(host.context());
    function Home() {
      useEffect(() => {
        void track("page_view", { page_name: "home", embedded: false }).then(() => flush());
      }, []);
      return (
        <button
          type="button"
          onClick={() => send("ui_click", { page_name: "home", element: "recent_session" })}
        >
          Open
        </button>
      );
    }
    const view = await render(<Home />);
    await settle(() => view.element.querySelector("button")?.click());
    expect(host.calls.map((call) => call.kind === "invoke" && call.method)).toEqual([
      "track",
      "flush",
      "track",
    ]);
    await view.unmount();
    disconnect();
  });
});
