/**
 * `@opendesignai/shell-sdk/react`: React adapters over the shell SDK, for products moving off
 * the shell's own modules. They keep the signatures product code already calls, so moving is a
 * change of import path. One exception: `Tracker.track` and `Tracker.send` take `Events[E]`, so a
 * parameter they are passed to as values must be typed with the same event map, not with a type
 * derived per event some other way (docs/contract.md §8 links the migration guide).
 *
 * Every adapter reaches the shell through `MountContext.bridge` and the core SDK; none imports
 * shell code or writes to the document. React is a peer dependency. Components read the SDK,
 * with the shell's capability list, through `useShellSdk()`.
 *
 * ```ts
 * export async function mount(el: HTMLElement, ctx: MountContext): Promise<MountHandle> {
 *   const sdk = await connectShell(ctx.bridge);
 *   const disconnect = tracker.connect(ctx);
 *   const root = createRoot(el);
 *   root.render(createElement(ShellProvider, { context: ctx, sdk }, createElement(App)));
 *   return { unmount: () => { root.unmount(); disconnect(); } };
 * }
 * ```
 */
export { ShellProvider, useShellSdk, type ShellProviderProps } from "./shell-provider.ts";
export {
  createI18n,
  type I18nAdapters,
  type I18nProviderProps,
  type I18nTools,
  type LanguageOption,
  type LocaleOf,
  type MessageCatalog,
  type MessageValues,
} from "./i18n.ts";
export { useRouteDocumentTitle } from "./document-title.ts";
export { useLeaveGuard } from "./leave-guard.ts";
export {
  createTracker,
  type FlushReceipt,
  type TrackReceipt,
  type TrackedEvents,
  type Tracker,
} from "./tracker.ts";
