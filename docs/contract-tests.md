# Contract tests

How a product runs the platform's contract tests ([contract §5](contract.md#5-contract-tests)
lists the checks). They need only the contract package and a DOM (happy-dom, jsdom or a
browser). The package, `@opendesignai/contracts`, is not published yet. Once it is, install it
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

`checkProduct()` returns a `ContractReport` (`{ ok, product, checks, negotiation, calls }`)
and does not depend on any test framework; `assertContract()` throws a plain `Error`.

Notes:

- Before `unmount()` the check emits `chrome@1` `leaveRequested`, as the shell does.
- The check restores the title, `lang`, `dir` and `<html>`/`<body>` attributes it found changed.
- Run one product per test file (Vitest isolates files), and enable CSS processing in Vitest
  (`css: true`) if styles are imported from CSS files, so they reach the document.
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

Limits of `globals.styles`: it reads CSS text and samples computed styles; it does not run the
cascade.

- Any selector with a class, id or attribute counts as scoped, so an unprefixed class such as
  `.button` passes even though it can match outside the product. Prefix class names (Tailwind
  `prefix(…)`) or scope rules to `[data-od-product]`.
- On `<html>` only `lang`, `dir`, `style` and `class` are watched; other attributes such as
  `data-theme` are not. On `<body>`, `style` and `class`.
- The computed-style probe covers margins, padding, `box-sizing`, font, `color`,
  `background-color` and `overflow` of `<html>` and `<body>`. happy-dom applies no user-agent
  stylesheet, so values can differ from a browser.
- Stylesheets the check cannot read (cross-origin `<link>`) are a warning; only the computed
  styles cover them.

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
