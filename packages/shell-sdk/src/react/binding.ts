/**
 * What the adapters share for one mount: the bridge's SDK clients and the route title stack.
 * Internal to this entry; products reach it only through `ShellProvider` and the adapters.
 */
import type { MountContext } from "@open-design/contracts";
import { createContext, useContext, type Context } from "react";
import { createShellSdk, type ShellSdk } from "../index.ts";

export interface ShellBinding {
  context: MountContext;
  /** Typed clients for the core capabilities; the adapters use `i18n`, `tracking`, `chrome`. */
  sdk: ShellSdk;
  /** Route titles, most recent last; the shell shows the last one (`chrome@1` `setTitle`). */
  titles: TitleStack;
}

interface TitleStack {
  /** Adds a title on top; returns the function that removes it again. */
  push(title: string): () => void;
}

export const ShellContext: Context<ShellBinding | null> = createContext<ShellBinding | null>(null);

/** The binding of the nearest `ShellProvider`, or null outside one (tests, standalone use). */
export function useShellBinding(): ShellBinding | null {
  return useContext(ShellContext);
}

export function bindShell(context: MountContext): ShellBinding {
  // The core capability groups exist whatever the shell offers, so no capability list is needed.
  const sdk = createShellSdk(context.bridge, []);
  return { context, sdk, titles: titleStack(sdk) };
}

function titleStack(sdk: ShellSdk): TitleStack {
  const entries: { title: string }[] = [];
  let shown: string | null = null;
  const sync = (): void => {
    const top = entries.at(-1)?.title ?? null;
    if (top === shown) return;
    shown = top;
    void sdk.chrome.setTitle({ title: top });
  };
  return {
    push(title) {
      const entry = { title };
      entries.push(entry);
      sync();
      return () => {
        const index = entries.lastIndexOf(entry);
        if (index !== -1) entries.splice(index, 1);
        sync();
      };
    },
  };
}
