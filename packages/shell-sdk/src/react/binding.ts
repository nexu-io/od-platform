/**
 * What the adapters share for one mount: its SDK, the clients they call and the route title
 * stack. Internal to this entry; products reach it only through `ShellProvider`,
 * `useShellSdk()` and the adapters.
 */
import type { MountContext } from "@opendesignai/contracts";
import { createContext, useContext, type Context } from "react";
import type { ShellSdk } from "../index.ts";
import type { CoreClients } from "./core-clients.ts";
import type { LeaveGuards } from "./leave-guards.ts";

export interface ShellBinding {
  context: MountContext;
  /**
   * The mount's SDK, built from the shell's capability list; null while that list is not
   * known. Never an SDK built from a list the shell did not give.
   */
  sdk: ShellSdk | null;
  /** The groups the adapters call; they work from the first render, before `sdk` is known. */
  core: CoreClients;
  /** Route titles, most recent last; the shell shows the last one (`chrome@1` `setTitle`). */
  titles: TitleStack;
  guards: LeaveGuards;
}

export interface TitleStack {
  /** Adds a title on top; returns the function that removes it again. */
  push(title: string): () => void;
}

export const ShellContext: Context<ShellBinding | null> = createContext<ShellBinding | null>(null);

/** The binding of the nearest `ShellProvider`, or null outside one (tests, standalone use). */
export function useShellBinding(): ShellBinding | null {
  return useContext(ShellContext);
}

/** A title stack that shows its top title through `chrome`, and null when it is empty. */
export function titleStack(chrome: CoreClients["chrome"]): TitleStack {
  const entries: { title: string }[] = [];
  let shown: string | null = null;
  let scheduled = false;
  const sync = (): void => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      const top = entries.at(-1)?.title ?? null;
      if (top === shown) return;
      shown = top;
      void chrome.setTitle({ title: top });
    });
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
