/**
 * The mount context for React components. A product wraps its root in `ShellProvider` inside
 * `mount()`; the adapters in this entry read the bridge from it. No adapter imports shell
 * modules or touches the document: every call crosses through `ctx.bridge`.
 */
import type { MountContext } from "@opendesignai/contracts";
import {
  createElement,
  useEffect,
  useId,
  useMemo,
  useState,
  type JSX,
  type ReactNode,
} from "react";
import { connectShell, type ShellSdk } from "../index.ts";
import { ShellContext, titleStack, useShellBinding, type ShellBinding } from "./binding.ts";
import { coreClients } from "./core-clients.ts";
import { createLeaveGuards } from "./leave-guards.ts";

export interface ShellProviderProps {
  /** The context the shell passed to `mount(el, ctx)`. */
  context: MountContext;
  /**
   * The mount's SDK, from `await connectShell(ctx.bridge)` in `mount()`; it must be connected to
   * `context.bridge`, or the provider throws. With it, `useShellSdk()` returns it from the first
   * render. Without it, the provider asks the shell for its capabilities itself when it mounts,
   * and `useShellSdk()` returns null until they arrive.
   */
  sdk?: ShellSdk;
  children?: ReactNode;
}

/**
 * Gives the components below it the product's mount context. Render it at the product's root,
 * from `mount()`, with the context the shell passed and the SDK connected to its bridge:
 *
 * ```ts
 * const sdk = await connectShell(ctx.bridge);
 * root.render(createElement(ShellProvider, { context: ctx, sdk }, createElement(App)));
 * ```
 */
export function ShellProvider({ context, children }: ShellProviderProps): JSX.Element;
// The API guard compares parameters as written, so the published declaration above keeps the
// parameter it shipped with; `sdk` arrives through `ShellProviderProps` like any other prop.
export function ShellProvider(props: ShellProviderProps): JSX.Element {
  const { context, sdk, children } = props;
  const { bridge } = context;
  if (sdk !== undefined && sdk.bridge !== bridge) {
    throw new Error(
      "ShellProvider: `sdk` is connected to another bridge than `context.bridge`; pass the SDK that connectShell(ctx.bridge) returned for this mount",
    );
  }
  const [connected, setConnected] = useState<ShellSdk | null>(null);
  useEffect(() => {
    if (sdk !== undefined) return undefined;
    let live = true;
    void connectShell(bridge).then((next) => {
      if (live) setConnected(next);
    });
    return () => {
      live = false;
    };
  }, [bridge, sdk]);
  // An SDK connected to an earlier bridge never shows: until this bridge's list arrives, null.
  const current = sdk ?? (connected?.bridge === bridge ? connected : null);
  // The adapters' clients and the title stack stay the same while the capability list arrives.
  const core = useMemo(() => sdk ?? coreClients(bridge), [sdk, bridge]);
  const titles = useMemo(() => titleStack(core.chrome), [core]);
  const aggregateId = useId();
  const guards = useMemo(
    () => createLeaveGuards(core.chrome, bridge, aggregateId),
    [core, bridge, aggregateId],
  );
  const supportsConfirmation = current?.chrome.confirmLeave !== undefined;
  useEffect(() => {
    if (supportsConfirmation) guards.enableSlots();
  }, [supportsConfirmation, guards]);
  const binding = useMemo(
    (): ShellBinding => ({ context, sdk: current, core, titles, guards }),
    [context, current, core, titles, guards],
  );
  return createElement(ShellContext, { value: binding }, children);
}

/**
 * The mount's SDK, with the shell's capability list: `available()` and `models` say what the
 * shell offers. It is the `sdk` given to the nearest `ShellProvider`, or the SDK the provider
 * connected itself. Null outside a `ShellProvider` and, when the provider got no `sdk`, until
 * the shell has answered `capabilities()`; the component renders again when it has. If the
 * shell cannot list its capabilities, the SDK offers none (as from `connectShell`).
 */
export function useShellSdk(): ShellSdk | null {
  return useShellBinding()?.sdk ?? null;
}
