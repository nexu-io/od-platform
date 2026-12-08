/**
 * A log of mount events and of what the shell could not check. Builds made with
 * `VITE_OD_DIAGNOSTICS=1` (the browser tests) expose it as `window.odShellDiagnostics`; other
 * builds keep nothing.
 */
export type ShellEvent =
  | { type: "mount-start" | "mounted"; product: string }
  | { type: "mount-failed"; product: string; detail: string }
  | { type: "unmounted"; product: string; leftoverNodes: number; leakedSubscriptions: number }
  /** A `mount()` that settled after `unmounted` (the shell stopped waiting) was unmounted. */
  | { type: "unmounted-late"; product: string; leftoverNodes: number }
  | { type: "unknown-settings-section"; product: string }
  /**
   * A back or forward to or from an entry without `history.state.idx`: the history coordinator
   * could not place it and let it through unchecked (`routing/history.ts`).
   */
  | { type: "traversal-without-index"; from: string; to: string };

const enabled = import.meta.env.VITE_OD_DIAGNOSTICS === "1";
const events: (ShellEvent & { at: number })[] = [];
type MountResult = { type: "mounted" | "mount-failed"; product: string };
let mountListener: ((event: MountResult) => void) | undefined;

if (enabled) {
  Object.defineProperty(window, "odShellDiagnostics", { value: { events }, configurable: false });
}

export function record(event: ShellEvent): void {
  if (enabled) events.push({ ...event, at: performance.now() });
  if (event.type === "mounted" || event.type === "mount-failed") {
    mountListener?.({ type: event.type, product: event.product });
  }
}

export function observeMount(listener: (event: MountResult) => void) {
  mountListener = listener;
  return () => {
    mountListener = undefined;
  };
}

/**
 * Something the shell let through unchecked because a product breaks a rule of the contract
 * (§1.2). Development builds warn in the console and diagnostics builds record the event.
 */
export function reportUnchecked(event: ShellEvent, warning: string): void {
  record(event);
  if (import.meta.env.DEV) console.warn(`[od-shell] ${warning}`);
}
