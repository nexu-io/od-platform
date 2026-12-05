// @vitest-environment happy-dom
import {
  hostErr,
  hostOk,
  type HostCapabilityDescriptor,
  type HostInvokeResult,
  type LeaveGuard,
} from "@opendesignai/contracts";
import { createFakeHost, requestFakeLeave, type FakeHost } from "@opendesignai/contracts/testing";
import { useEffect } from "react";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { ShellProvider, useLeaveGuard } from "./index.ts";
import { render, settle } from "./render.fixture.ts";

const confirmations = (host: FakeHost) =>
  host.calls.filter((call) => call.kind === "invoke" && call.method === "confirmLeave");
const noSave = () => {};

function Guard({ onLeave }: { onLeave: () => void | Promise<void> }) {
  useLeaveGuard("Unsaved changes", { onLeave });
  return null;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("useLeaveGuard", () => {
  it("keeps one subscription and confirms only after all current handlers finish", async () => {
    const host = createFakeHost({ product: "acme" });
    const context = host.context();
    const firstSave = Promise.withResolvers<void>();
    const secondSave = Promise.withResolvers<void>();
    const old = vi.fn<() => void>();
    const first = vi.fn<() => Promise<void>>(() => firstSave.promise);
    const second = vi.fn<() => Promise<void>>(() => secondSave.promise);
    const tree = (onLeave: () => void | Promise<void>, showFirst = true) => (
      <ShellProvider context={context}>
        {showFirst && <Guard onLeave={onLeave} />}
        <Guard onLeave={second} />
      </ShellProvider>
    );
    const view = await render(tree(old));
    await view.rerender(tree(first));
    expect(host.calls.filter((call) => call.kind === "subscribe")).toHaveLength(1);
    expect(host.state.leaveGuards?.size).toBe(2);

    const left = requestFakeLeave(host);
    await settle(() => firstSave.resolve());
    expect(old).not.toHaveBeenCalled();
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
    expect(confirmations(host)).toEqual([]);

    await settle(() => secondSave.resolve());
    await expect(left).resolves.toBe(true);
    expect(confirmations(host)).toMatchObject([{ result: { ok: true, data: null } }]);
    await view.rerender(tree(first, false));
    expect(host.state.leaveGuards?.size).toBe(1);
    await view.unmount();
    expect(host.state.leaveGuards?.size).toBe(0);
    expect(host.activeSubscriptions()).toBe(0);
  });

  it("returns a typed confirmation function that rejects an expired request", async () => {
    const host = createFakeHost({ product: "acme" });
    let confirmLeave: ReturnType<typeof useLeaveGuard> | undefined;
    let expired: string | undefined;
    function FailingGuard() {
      const confirm = useLeaveGuard("Unsaved changes", {
        onLeave({ requestId }) {
          expired = requestId;
          throw new Error("Saving failed");
        },
      });
      expectTypeOf(confirm).toEqualTypeOf<(requestId: string) => Promise<HostInvokeResult<null>>>();
      useEffect(() => {
        confirmLeave = confirm;
      }, [confirm]);
      return null;
    }
    const view = await render(
      <ShellProvider context={host.context()}>
        <FailingGuard />
      </ShellProvider>,
    );
    await expect(requestFakeLeave(host, "navigate", 0)).resolves.toBe(false);
    expect(confirmations(host)).toEqual([]);
    expect(expired).toBeTypeOf("string");
    await expect(confirmLeave!(expired!)).resolves.toMatchObject({
      ok: false,
      error: { code: "CONFLICT" },
    });
    expect(host.state.leaveGuards?.size).toBe(1);
    await view.unmount();
  });

  it("confirms a close synchronously while the capability list is pending", async () => {
    const confirm = vi.fn<() => HostInvokeResult<null>>(() => hostOk(null));
    const host = createFakeHost({
      product: "acme",
      handlers: { "chrome@1": { confirmLeave: confirm } },
    });
    const capabilities = Promise.withResolvers<HostCapabilityDescriptor[]>();
    const context = {
      ...host.context(),
      bridge: { ...host.bridge, capabilities: () => capabilities.promise },
    };
    const view = await render(
      <ShellProvider context={context}>
        <Guard onLeave={noSave} />
      </ShellProvider>,
    );
    host.emit("chrome@1", "leaveRequested", { reason: "close", requestId: "pending" });
    expect(confirm).toHaveBeenCalledOnce();
    await settle(async () => capabilities.resolve(await host.bridge.capabilities()));
    await view.unmount();
  });

  it.each([true, false])(
    "clears saved guards for a legacy host (request ID supplied: %s)",
    async (requestIdSupplied) => {
      const host = createFakeHost({
        product: "acme",
        handlers: { "chrome@1": { confirmLeave: () => hostErr("UNSUPPORTED", "legacy host") } },
      });
      const view = await render(
        <ShellProvider context={host.context()}>
          <Guard onLeave={noSave} />
        </ShellProvider>,
      );
      const left = requestIdSupplied
        ? await requestFakeLeave(host)
        : await settle(() => host.emit("chrome@1", "leaveRequested", { reason: "navigate" }));
      expect(left).toBe(requestIdSupplied ? true : undefined);
      expect(confirmations(host)).toMatchObject(
        requestIdSupplied ? [{ result: { error: { code: "UNSUPPORTED" } } }] : [],
      );
      expect(host.state.leaveGuards?.size).toBe(0);
      await view.unmount();
    },
  );

  it("keeps the remaining guard when an older shell only has one slot", async () => {
    const host = createFakeHost({
      product: "acme",
      handlers: {
        "chrome@1": {
          setLeaveGuard: ({ guard }) => {
            host.state.leaveGuard = guard as LeaveGuard | null;
            return hostOk(null);
          },
        },
      },
    });
    const context = host.context();
    const legacy = { ...context, bridge: { ...context.bridge, capabilities: async () => [] } };
    const tree = (first: boolean) => (
      <ShellProvider context={legacy}>
        {first && <Guard onLeave={noSave} />}
        <Guard onLeave={noSave} />
      </ShellProvider>
    );
    const view = await render(tree(true));
    expect(host.state.leaveGuard?.message).toBe("Unsaved changes");
    await view.rerender(tree(false));
    expect(host.state.leaveGuard?.message).toBe("Unsaved changes");
    await view.unmount();
    expect(host.state.leaveGuard).toBeNull();
  });
});
