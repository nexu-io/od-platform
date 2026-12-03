/**
 * The mount context for React components. A product wraps its root in `ShellProvider` inside
 * `mount()`; the adapters in this entry read the bridge from it. No adapter imports shell
 * modules or touches the document: every call crosses through `ctx.bridge`.
 */
import type { MountContext } from "@open-design/contracts";
import { createElement, useMemo, type JSX, type ReactNode } from "react";
import { bindShell, ShellContext } from "./binding.ts";

export interface ShellProviderProps {
  /** The context the shell passed to `mount(el, ctx)`. */
  context: MountContext;
  children?: ReactNode;
}

/**
 * Gives the components below it the product's mount context. Render it at the product's root,
 * from `mount()`, with the context the shell passed:
 *
 * ```ts
 * root.render(createElement(ShellProvider, { context: ctx }, createElement(App)));
 * ```
 */
export function ShellProvider({ context, children }: ShellProviderProps): JSX.Element {
  const binding = useMemo(() => bindShell(context), [context]);
  return createElement(ShellContext.Provider, { value: binding }, children);
}
