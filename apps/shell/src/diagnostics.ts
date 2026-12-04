/**
 * A log of mount events. Builds made with `VITE_OD_DIAGNOSTICS=1` (the browser tests) expose
 * it as `window.odShellDiagnostics`; other builds keep nothing.
 */
export type ShellEvent =
  | { type: "mount-start" | "mounted"; product: string }
  | { type: "mount-failed"; product: string; detail: string }
  | { type: "unmounted"; product: string; leftoverNodes: number; leakedSubscriptions: number }
  /** A `mount()` that settled after `unmounted` (the shell stopped waiting) was unmounted. */
  | { type: "unmounted-late"; product: string; leftoverNodes: number };

const enabled = import.meta.env.VITE_OD_DIAGNOSTICS === "1";
const events: (ShellEvent & { at: number })[] = [];

if (enabled) {
  Object.defineProperty(window, "odShellDiagnostics", { value: { events }, configurable: false });
}

export function record(event: ShellEvent): void {
  if (enabled) events.push({ ...event, at: performance.now() });
}
