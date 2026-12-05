# Using capabilities from product code

How product code reaches the capabilities of [contract §2](contract.md#2-capabilities-v1):
`connectShell` in `mount()`, the React entry, and the adapters. This page was split out of the
contract to keep it under 800 lines; the contract stays the source of truth for each capability.

```ts
import { connectShell } from "@opendesignai/shell-sdk";

export async function mount(el: HTMLElement, ctx: MountContext) {
  const sdk = await connectShell(ctx.bridge);
  const account = await sdk.session.getAccount();
  if (account.ok && account.data.state === "signed-in") {
    /* … */
  }
  const off = sdk.i18n.on("localeChanged", ({ locale }) => render(locale));
  if (sdk.models) {
    /* optional capability: undefined when the shell lacks it */
  }
  return {
    unmount: () => {
      off(); /* … */
    },
  };
}
```

Every SDK method resolves to a `HostInvokeResult` and never throws, even if a bridge breaks
the rules. `sdk.available("billing@1")` says whether the shell offers a capability; groups for
the eight core capabilities always exist and resolve to `UNSUPPORTED` when not offered. Each
group has an `on(event, callback)`, so no capability may define a method named `on`.

`available()` and `models` follow the list the shell returned from `capabilities()`; no SDK
guesses it. `connectShell` resolves once the shell has answered. If the shell cannot list its
capabilities (`capabilities()` throws, rejects or returns no list), the SDK offers none:
`available()` is false and `models` is `undefined`, while the core groups still call the
bridge.

The SDK exposes an optional method such as `sdk.chrome.confirmLeave` when the host lists it
in its descriptor. When the method is absent, use the capability's documented fallback.

## Cancellation and timeouts

Use `withInvokeOptions` to apply options to each call through an SDK view.

```ts
import { withInvokeOptions } from "@opendesignai/shell-sdk";

const timedSdk = withInvokeOptions(sdk, { signal, timeoutMs: 5_000 });
const account = await timedSdk.session.getAccount();
```

The same options work as the fourth argument of `sdk.bridge.invoke`. Options passed directly
to the view's bridge override the defaults. The deadline is per call and optional. Use a
finite, non-negative `timeoutMs`. Zero times out before the handler starts. An
already aborted signal also skips the handler. Older bridges may ignore the options.

## Desktop compatibility

The desktop `HostInvokeResult`, `HostErrorCode` and `HostCapabilityDescriptor` are assignable
to the platform types. A desktop bridge is structurally compatible apart from `info()`.
The platform's `HostInfo` includes the bound product and spec version. The platform passes
capability ids such as `session@1`, while desktop passes bare names. Platform results can
carry additional error codes and require translation for desktop callers. The type tests
in `packages/contracts/src/desktop-compat.test.ts` run with `pnpm typecheck`.

## From React

With `@opendesignai/shell-sdk/react`, the mount passes the SDK it connected to `ShellProvider`,
and components read it with `useShellSdk()`:

```ts
import { connectShell } from "@opendesignai/shell-sdk";
import { ShellProvider, useShellSdk } from "@opendesignai/shell-sdk/react";

export async function mount(el: HTMLElement, ctx: MountContext) {
  const sdk = await connectShell(ctx.bridge);
  const root = createRoot(el);
  root.render(createElement(ShellProvider, { context: ctx, sdk }, createElement(App)));
  return { unmount: () => root.unmount() };
}

function ModelPicker() {
  const sdk = useShellSdk();
  if (!sdk?.models) return null; // the shell lacks models@1
  /* … */
}
```

- **Before the list arrives.** With `sdk` there is no such moment: `useShellSdk()` returns it
  from the first render. A `ShellProvider` without `sdk` asks the shell for its capabilities
  itself when it mounts; until the shell answers, `useShellSdk()` returns `null`, and the
  component renders again when it has. Outside a `ShellProvider` it is `null` too. The adapters
  (`createI18n`, `useRouteDocumentTitle`, `createTracker`) need no list and work from the first
  render either way; the tracker sends, and a shell without `tracking@1` answers `UNSUPPORTED`.
  If the shell never answers `capabilities()`, `await connectShell(ctx.bridge)` never returns,
  so a `mount()` that awaits it before rendering never renders. Without `sdk` the product renders
  and the adapters work as usual; only `useShellSdk()` stays `null`.
- **Which bridge a mount's calls reach.** `useShellSdk()`, `I18nProvider` and
  `useRouteDocumentTitle` reach only the bridge of the `ShellProvider` they render under.
  `ShellProvider` throws when `sdk` is connected to another bridge than `context.bridge`; when
  `context.bridge` changes, `useShellSdk()` is `null` until the new bridge's list arrives. A
  tracker the product creates once serves the mounts connected to it as long as they share one
  bridge. With mounts on different bridges at once it sends nothing and reports it with
  `console.error` until one bridge is left; disconnecting one mount never affects another. A
  tracker created once routes each call by the mounts connected when the call runs, so a call
  that runs after its mount unmounted (a late `then`, a dynamic `import()`) goes to the mount
  connected then, or nowhere. A product that runs several mounts at once, or whose events must
  never reach another mount's bridge, creates one tracker per mount
  ([Motion's migration](motion-migration.md#several-mounts-at-once)).
