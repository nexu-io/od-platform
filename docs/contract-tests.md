# Contract tests

The platform's [contract tests](contract.md#5-contract-tests) need only the contract package
and a DOM (happy-dom, jsdom or a browser). The package, `@opendesignai/contracts`, is not published yet. Once it is, install it
with `pnpm add -D @opendesignai/contracts@alpha vitest happy-dom`. Until then, outside
od-platform it can only be used as a tarball packed in this repository, as `pnpm contract:pack`
does (below).

`test/contract.test.js`:

```js
// @vitest-environment happy-dom
import { assertContract, checkProduct } from "@opendesignai/contracts/testing";
import { it } from "vitest";
import manifest from "../open-design.json" with { type: "json" };

it("honours the platform contract", async () => {
  const report = await checkProduct({
    manifest,
    // `load` lets the check also see stylesheets injected when the module is imported.
    load: () => import("../src/mount.js"),
    // Optional: drive the UI so the product exercises its capabilities.
    exercise: async ({ element, host }) => {
      element.querySelector("button")?.click();
      await host.bridge.invoke("i18n@1", "setLocale", { locale: "zh-CN" });
    },
  });
  assertContract(report); // throws with one line per failed check
});
```

`checkProduct()` returns a `ContractReport` with `checks`, optional `runtimeChecks` and
the bridge calls from both mount cycles. `assertContract()` checks both lists and throws a
plain `Error` on failure.

Notes:

- After a successful first mount and unmount, the TCK mounts the loaded module on a fresh
  element in the same fake shell and unmounts it again. The optional `exercise` runs in the
  first cycle. Both cycles emit `chrome@1` `leaveRequested` before calling `unmount()`.
- Use `load` to observe effects that happen while importing the product. Run checks serially
  in a fresh document per product. Vitest isolates test files. Enable CSS processing in Vitest
  (`css: true`) if the product imports CSS so those styles reach the document.
- React products render asynchronously; pass `settle: () => act(async () => {})` if two
  macrotasks are not enough.
- Simulate other shells with `host`: `{ capabilities: [...] }` (offer fewer),
  `{ status: { "models@1": "degraded" } }`, `{ state: { account: … } }`,
  `{ handlers: { "billing@1": { getSummary: () => hostOk(…) } } }`.
- `createFakeHost({ product })` is also usable on its own: it records every call in `calls`
  and its in-memory state (storage under `od.<product>.v<schemaVersion>.`, title, navigation,
  tracking) in `state`. `checkProduct()` takes the product id, storage schema version,
  analytics product and any `od.storage.legacyKeys` from the manifest.
- To test migration on its own, pass `legacyKeys` to `createFakeHost()` and seed the original
  keys in `state.storage.local` or `state.storage.session`. The fake host copies on first read
  and retains the original value. Removing a destination prevents another copy.
- Use `requestFakeLeave(host, reason?, timeoutMs?)` to emit `leaveRequested` and wait for
  confirmation or for all guard slots to clear. It resolves to `false` if guards remain at the
  deadline. The legacy slot is in `state.leaveGuard` and named slots are in `state.leaveGuards`.
- A successful `exercise` step is reported as a passing `mount.exercise` check.

## Checks

| Check                            | Fails when                                                                                                                       |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `environment`                    | there is no DOM                                                                                                                  |
| `manifest.valid`                 | the manifest breaks a rule in 1.1                                                                                                |
| `manifest.negotiation`           | the fake shell would not load the product (e.g. a required capability it does not offer)                                         |
| `mount.handle`                   | `mount` throws, times out, or returns no `unmount()`                                                                             |
| `mount.renders`                  | nothing was rendered into the mount element                                                                                      |
| `mount.exercise`                 | the `exercise` step throws                                                                                                       |
| `unmount.empties-root`           | nodes remain in the mount element after `unmount()`                                                                              |
| `unmount.no-leftover-nodes`      | nodes the product added to `<body>` remain (nodes left in `<head>` are a warning)                                                |
| `unmount.releases-subscriptions` | bridge subscriptions are still active after `unmount()`                                                                          |
| `globals.styles`                 | Root styles or classes changed, sampled computed styles changed, or a stylesheet contains global selectors or forbidden at-rules |
| `globals.title`                  | `document.title` changed, even if restored later                                                                                 |
| `globals.lang`                   | `<html lang>` or `dir` changed, even if restored later                                                                           |
| `capabilities.declared`          | the product invoked or subscribed to a capability its manifest does not declare                                                  |

The additional diagnostics are in `report.runtimeChecks`. Errors there also fail
`assertContract()`.

| Check                        | Fails when                                                                 |
| ---------------------------- | -------------------------------------------------------------------------- |
| `globals.storage`            | the product writes to `localStorage` or `sessionStorage` directly          |
| `globals.history`            | `history.pushState()` or `replaceState()` navigates outside `ctx.basePath` |
| `globals.custom-elements`    | the product calls `customElements.define()` and registers an element       |
| `unmount.releases-listeners` | tracked `window` or `document` listeners remain after unmount              |
| `unmount.releases-timers`    | tracked timeouts or intervals remain after unmount                         |
| `mount.remount`              | the second mount and unmount cycle fails a check                           |

### Detection limits

The TCK is a diagnostic tool. Running a product through it provides no security isolation.

- During `od-app check`, the route worker handles these browser APIs locally on both
  the global object and its window. `fetch` and `XMLHttpRequest` return HTTP 503 with
  `X-OD-App-Check: offline`. `WebSocket` emits error and close events, `EventSource`
  emits an error and closes, and `navigator.sendBeacon` returns false. These calls make
  no network connections. Imported Node networking modules and other realms remain
  outside this check.
- Each route reports the first 100 attempts in `diagnostics` at `info` severity. The
  method (up to 32 characters) identifies the HTTP method, `WebSocket` or `EventSource`.
  HTTP(S) and WS(S) URLs omit credentials, query and fragment. Other URLs retain only
  their scheme. URLs are limited to 2,048 characters. Attempts alone do not fail the check.
- Lightning CSS traverses selectors, nesting, `@scope` and document-wide at-rules. The
  heuristic treats a class, id or attribute as an anchor. An unprefixed `.button` can
  therefore pass and still match the shell. Scope rules to `[data-od-product]` or use
  product-prefixed classes. The standalone `findGlobalSelectors(css)` has no product identity
  and flags all `@property` rules. `checkProduct()` applies the manifest-based exception
  [in the contract](contract.md#cascade-layers).
- The scan reports unreadable stylesheets and parser recovery as warnings. The runtime probe
  samples computed margins, padding, `box-sizing`, fonts, colors and overflow on `<html>`
  and `<body>`, plus computed custom properties on `<html>`. happy-dom can compute different
  values from a browser. Attribute checks cover `lang`, `dir`, `style` and `class` on
  `<html>` and `style` and `class` on `<body>`.
- Runtime checks observe calls through the instrumented window and document while each mount
  cycle runs. Previously saved browser methods, other realms, and effects that occur between
  snapshots can escape detection. Leaving a timeout or interval active fails the check.
  Listener tracking accounts for removal, `once` and aborted signals. It recognizes React
  DOM's one shared `selectionchange` delegate when a renderer first mounts in the document.
  A single persistent `window` capture listener for `textInput` installed during the first
  mount in a realm is kept as a shared editor listener with a warning. Additional listeners
  left on remount still fail the check.
- Storage method calls are observed on the test window's storage objects. Named property
  assignments and deletions are detected when they change the mounted or unmounted snapshot.
- The TCK restores watched DOM attributes, title, storage contents and the current history
  URL and state. It removes tracked leaked listeners and clears tracked pending timers.
  History entries added by a product and custom element definitions can remain in the
  document.

The testing entry uses `lightningcss-wasm` 1.33.0, the same Lightning CSS release as the
workspace's Vite toolchain. Its visitor API supplies the same parser in Node and browser
test runners. The runtime dependency declares MPL-2.0 and bundles the MIT-licensed
`napi-wasm`.

`pnpm contract:pack` (part of `pnpm check`) proves this works outside od-platform: it packs
`@opendesignai/contracts` and `@opendesignai/shell-sdk`, installs the tarballs with React into a
copy of `packages/contracts/smoke/external-product` in a temporary directory outside the
workspace, and runs that project's tests: the contract tests, the SDK over the fake shell, and
the React entry rendered with the project's own React. It also checks that each tarball carries
the `.d.ts` of every entry and type-checks a TypeScript consumer of all four entries with the
catalog's TypeScript (strict, no `skipLibCheck`), under bundler and `nodenext` resolution. Set
`OD_KEEP_SMOKE=1` to keep the directory. The build checks the packages first: tsdown runs
publint and attw (`esm-only`) on `@opendesignai/contracts` and `@opendesignai/shell-sdk`, and a
problem fails it.
