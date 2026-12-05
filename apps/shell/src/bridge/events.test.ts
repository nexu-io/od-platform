import { describe, expect, it, vi } from "vitest";
import { createSessions } from "../products/sessions.ts";
import { createEvents } from "./events.ts";
import { createProductBridge } from "./product-bridge.ts";

describe("events@1", () => {
  it("delivers to the sender, other products and the shell with independent payloads", async () => {
    const sessions = createSessions();
    const events = createEvents(sessions);
    const alpha = createProductBridge("alpha", [events.provider]);
    const beta = createProductBridge("beta", [events.provider]);
    const stopAlpha = sessions.register("alpha", { emit: alpha.emit, disposed: Promise.resolve() });
    const stopBeta = sessions.register("beta", { emit: beta.emit, disposed: Promise.resolve() });
    const heard = vi.fn<(payload: unknown) => void>();
    const shellHeard = vi.fn<(payload: unknown) => void>();
    alpha.bridge.subscribe("events@1", "alpha:saved", (payload) => {
      (payload as { id: number }).id = 2;
    });
    beta.bridge.subscribe("events@1", "alpha:saved", heard);
    const off = events.subscribe("alpha:saved", shellHeard);

    const invoke = (topic: string) =>
      alpha.bridge.invoke("events@1", "publish", { topic, payload: { id: 1 } });
    await expect(invoke("alpha:saved")).resolves.toEqual({ ok: true, data: { delivered: 3 } });
    expect(heard.mock.calls).toEqual([[{ id: 1 }]]);
    expect(shellHeard.mock.calls).toEqual([[{ id: 1 }]]);
    await expect(invoke("beta:saved")).resolves.toMatchObject({ error: { code: "POLICY_DENIED" } });
    await expect(invoke("shell:saved")).resolves.toMatchObject({
      error: { code: "POLICY_DENIED" },
    });
    await expect(invoke("saved")).resolves.toMatchObject({ error: { code: "INVALID_PARAMS" } });

    beta.bridge.subscribe("events@1", "shell:notice", heard);
    await expect(events.publish("notice", null)).resolves.toEqual({
      ok: true,
      data: { delivered: 1 },
    });
    expect(heard).toHaveBeenLastCalledWith(null);
    beta.close();
    stopBeta();
    await expect(invoke("alpha:saved")).resolves.toEqual({ ok: true, data: { delivered: 2 } });
    off();
    alpha.close();
    stopAlpha();
  });
});
