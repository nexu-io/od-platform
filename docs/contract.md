# Platform contract (v1, pre-release)

This is the contract between the od-platform shell and openX product apps (Motion, Game,
…). It lives in two packages:

| Package                           | What it holds                                                                                                                                                                                                                                        |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@opendesignai/contracts`         | Manifest types and validation, the host bridge, capability definitions, negotiation, the manifest JSON Schema. Zero runtime dependencies.                                                                                                            |
| `@opendesignai/contracts/testing` | Contract tests a product runs in its own CI: a fake shell and `checkProduct()`.                                                                                                                                                                      |
| `@opendesignai/shell-sdk`         | A typed layer over the bridge that product code calls. Depends on `@opendesignai/contracts` and lazy-loads the OpenFeature Web SDK for optional feature evaluations ([guide](feature-tree.md#sdk-opt-in-migration-next-additive-shell-sdk-release)). |
| `@opendesignai/shell-sdk/react`   | React adapters for products moving off the shell's modules ([migration](motion-migration.md#1-moving-off-the-shell-modules)). Requires React and React DOM `^19.2.0`.                                                                                |

Version `0.1.0-alpha.5` (Apache-2.0). The contract stays in pre-release until Game joins Motion.
The packages are published to the public npm registry under the `alpha` dist-tag. Releases
after the [manual first release](release.md) use npm trusted publishing (OIDC) from CI.

The rules follow the desktop host contract (`UniversalHostBridge` in openmotion
`shared/desktop-contract.ts`): only the envelope is frozen, features live in capabilities that
each carry a version, and the shell and products negotiate capability by capability instead
of comparing release versions.

## 1. The frozen envelope

The envelope is additive-only: fields and methods are added, never changed or removed.

### 1.1 Manifest (`open-design.json`)

```json
{
  "specVersion": "1",
  "name": "motion",
  "title": "OpenMotion",
  "version": "0.1.0",
  "od": {
    "kind": "product",
    "capabilities": [
      "session@1",
      "billing@1",
      "tracking@1",
      "i18n@1",
      "storage@1",
      "projects@1",
      "chrome@1",
      "events@1"
    ],
    "optionalCapabilities": ["models@1"],
    "app": {
      "mount": { "expose": "./App", "version": "1" },
      "nav": [
        {
          "path": "/",
          "label": "Motion Studio",
          "label_i18n": { "zh-CN": "Motion 工作室", "ja": "モーションスタジオ" }
        },
        { "path": "/skills", "label": "Skills" },
        { "path": "/brand-kit", "label": "Brand Kit" }
      ]
    }
  }
}
```

The same manifest is `packages/contracts/examples/motion.open-design.json`; a test validates it
with both validators and negotiates it. Motion's pages all live under `/motion` now (§1.2); how
its current URLs move is in [Motion's migration](motion-migration.md#2-urls).

| Field                      | Rule                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `specVersion`              | Positive integer string. A shell refuses manifests above the highest version it supports.                                                                                                                                                                                                                                                                                                                                  |
| `name`                     | `^[a-z][a-z0-9-]*$`, at most 64 characters, not a reserved name (§1.4). The product id, short and the only one: `motion`, `game` (§1.4).                                                                                                                                                                                                                                                                                   |
| `title`                    | Optional. Non-empty string: the display name, `OpenMotion`. Shown to people only, never used as an id.                                                                                                                                                                                                                                                                                                                     |
| `title_i18n`               | Optional. The display name per locale, `{ "zh-CN": "…" }`: an object of strings with at least one entry. Falls back to `title`.                                                                                                                                                                                                                                                                                            |
| `version`                  | Non-empty string: the product package version.                                                                                                                                                                                                                                                                                                                                                                             |
| `od.kind`                  | Always `"product"`.                                                                                                                                                                                                                                                                                                                                                                                                        |
| `od.capabilities`          | Required capabilities, as `name@major`. Required field; use `[]` for none. No duplicates.                                                                                                                                                                                                                                                                                                                                  |
| `od.optionalCapabilities`  | Capabilities the product uses when offered and hides features for otherwise. No duplicates.                                                                                                                                                                                                                                                                                                                                |
| `od.app.mount`             | Required when `od.app` is present: the product's one mount entry, `{ expose, version }` (§1.2). `expose`: the module exporting `mount`, as a package export subpath (`./App`); under module federation the same name is the exposed module. `version`: the mount entry version, `"1"` today.                                                                                                                               |
| `od.app.nav`               | Optional. Navigation entries the shell shows for the product, in order, each `{ path, label, label_i18n? }`. `path` is relative to the product's `basePath`: `/` or static segments (`/brand-kit`). `label` is the source text (1–128 characters) and also the message key in the product's message namespace, its `name`. `label_i18n` is the label per locale, with the rules of `title_i18n`; it falls back to `label`. |
| `od.tracking.product`      | Optional. Overrides the product id the shell adds to analytics events, to continue an existing series; defaults to `name`.                                                                                                                                                                                                                                                                                                 |
| `od.storage.schemaVersion` | Optional. Integer from 1: the schema version in every storage key (§2, `storage@1`); defaults to 1.                                                                                                                                                                                                                                                                                                                        |
| `od.storage.legacyKeys`    | Optional. Same-origin keys the shell may migrate into the product's storage (§2, `storage@1`).                                                                                                                                                                                                                                                                                                                             |

Optional fields are checked only when present. Every other field is allowed and ignored by a
shell that does not know it. Super Agent modes and other entry points arrive later as new
optional fields, each with its own version; a shell that does not know one ignores it. The
mount entry is the exception: a shell that does not know `od.app.mount.version` does not load
the product (§3). A product without `od.app` has no user interface, and the shell creates no
route for it.

`od.app.loading` may declare a static first-paint surface with `version: "1"`, a fragment of
`html`, and scoped `css`. The host may use it before the mount module runs. It contains only
public, passive presentation markup and styles from the trusted product build. Format `"1"`
accepts balanced layout and text tags, inline SVG shapes, and scoped styles without external
resources. Script, links, embedded documents, forms, and event or URL attributes are outside
this format. Provide a `role="status"` element around the localized loading message. A product
that sets `providesHeader: true`
supplies the integrated header slots at mount. Hosts skip loading formats they do not support.
Products can mark the changing region with `data-od-startup-content` to opt into a transition
between the placeholder and the mounted content. The header changes in the same frame.

For Motion's canonical Explore home, the host may add `data-od-startup-route="explore"` to
the existing `data-od-startup="motion"` wrapper when the resolved destination is
`/motion/explore` (including the registry home and legacy redirects). Editor/bookmark queries,
special embed or template entries, and community subpages use the generic startup instead.
HTTP does not carry fragments; the host's before-paint initialization removes the route
marker on root URLs with a fragment. Products can scope Explore-only styles to
`[data-od-startup="motion"][data-od-startup-route="explore"]`; absence of the optional marker
must retain a generic placeholder, including on older hosts. The marker shares the wrapper's
lifetime and does not change loading format `"1"`.

`od.app.preload` lists up to eight unique exposed module subpaths such as `./App`. The host
resolves them against the deployed build. The manifest contains logical module names, independent
of content hashes, asset URL prefixes, and the host's module loader.

The envelope reuses the field names of the plugin manifest schema (`open-design.plugin.v1.json`):
`specVersion`, `name`, `version`, `od.kind`, `od.capabilities`, and the optional `title` and
`title_i18n` with the same rules. New here are
`od.optionalCapabilities`, the `product` value of `od.kind` (plugin.v1 has `skill`, `scenario`,
`atom` and `bundle`) and the optional fields above. The rules are stricter than plugin.v1:
`name` matches `^[a-z][a-z0-9-]*$` (plugin.v1: `^[a-z0-9][a-z0-9._-]*$`) and has at most 64
characters; `specVersion` is a positive integer string (plugin.v1: any non-empty string); `od`
and `od.capabilities` are required; capability ids are `name@major`. Aligning this schema with
plugin.v1 in the open-design repository is a follow-up. Two envelope items of the architecture
plan are reserved and not defined yet: the declaration of internal tokens, and the rules for
Agent tools, whose namespace will be the product's `name` (§1.4).

- Validate in code with `validateManifest(value)` (returns problems with paths) or
  `isProductManifest(value)`.
- Editors and other tools can use the JSON Schema shipped as
  `@opendesignai/contracts/schema/product-manifest.v1.json`. A test keeps the schema and
  `validateManifest` in agreement.

A capability id is `name@major`. Names are lower camel case segments separated by dots
(`session`, `atom.installComponent`); the major is 1–999999999.

### 1.2 Mount entry

A product's entry module exports `mount`:

```ts
import type { MountContext, MountHandle } from "@opendesignai/contracts";

export function mount(el: HTMLElement, ctx: MountContext): MountHandle | Promise<MountHandle>;
```

- The shell creates `el`, sets `data-od-product="<name>"` on it, and calls `mount`. The product
  renders inside `el` only, owns its React root and its router, and returns `{ unmount() }`.
- `unmount()` (sync or async) removes everything the product rendered, inside and outside
  `el`, and releases every bridge subscription.
- A `mount()` that fails (throws or rejects) has no `unmount()`, so before it fails it releases
  what it already created: its router, its React root, its listeners. The shell can only empty
  `el` and drop the bridge subscriptions.

`MountContext`:

| Field      | Meaning                                                                                                                                                                                           |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bridge`   | The host bridge, bound to this product (storage prefix, event namespace, tracking product id).                                                                                                    |
| `basePath` | `productBasePath(name)`, e.g. `/motion` or `/studios/game`: the product's router uses it as its basename (see below). Navigation outside it goes through `chrome@1`.                              |
| `locale`   | BCP 47 locale chosen by the shell. Products never negotiate the language; changes arrive as `i18n@1` `localeChanged`.                                                                             |
| `env`      | `{ mode, features }`. `mode` is `web`, `desktop` or `embedded` (treat unknown modes as `web`); `features` are the shell's feature switches (absent key = off). Fixed for the lifetime of a mount. |

The optional mount hook `onSessionConfirmed?(listener: () => void): () => void` lets a product
opt into recovery after a mounted service reports HTTP 503. Register before starting requests.
The returned function unsubscribes. Registration applies only to this mount and does not change
manifest negotiation, the mount entry version or the `session@1` wire format.

1. Register with `const stop = ctx.onSessionConfirmed?.(resumePausedReads)`.
2. Pause affected reads and report the 503 immediately through `session@1.reportAuthFailure`.
   A handled result acknowledges the report. Keep reads paused until confirmation.
3. On confirmation, resume only the current mount's unavailable reads. Keep any newer sign-out
   or mismatch block in place. Never replay a write. Call `stop?.()` on teardown.

The shell confirms only after a fresh check of both sessions, the same user and workspace and
any active editor project. A changed owner or sign-out retires the mount. Hosts without this
hook and products without an active listener keep the previous 503 remount behavior.
See [mounted session checks](shell.md#mounted-session-checks).

Three groups of shell modules Motion uses today were not in the first capability list. Where
they went, and why:

- **Frame and navigation** (`useWorkspaceChrome`: settings, guest sign-in, the editor's leave
  guard, the page title, navigating outside the product) became the `chrome@1` capability. The
  product calls them at any time, the shell owns what they open, and they will grow, so they
  are versioned calls like every other capability.
- **`window` custom events** (`motion:account-changed`, `motion:agents-*`, …) became `events@1`
  and the events of each capability (`accountChanged`, `localeChanged`, …). Events must obey
  the same boundary rules as calls (JSON only, per-product namespaces), which `window` does
  not enforce, and a product in an iframe has a `window` of its own.
- **Runtime environment and feature switches** (`cloudRuntime`, `cloudFeatures`,
  `isDesktopApp`, `useCloudWebMode`) became `ctx.env`, a mount parameter. They are fixed for
  the lifetime of a mount and read synchronously while the product first renders; as a
  capability every read would be asynchronous.

#### Runtime modes and features

`env.mode` says only where the shell presents the app. The three modes are the three runtime
forms agreed in the platform meeting, and in all three the backend is the cloud:

| `mode`     | Runtime form agreed in the meeting                  |
| ---------- | --------------------------------------------------- |
| `web`      | The cloud web app                                   |
| `desktop`  | The cloud web app inside the desktop app            |
| `embedded` | The cloud web app in an iframe of an external Agent |

- **Backend differences are `features`, not modes.** Motion detects today whether its backend
  runs diskless in the cloud from signals such as
  `<meta name="openmotion-runtime" content="cloud-diskless">` (`studio/src/utils/cloudRuntime.ts`).
  On the platform the shell sets a switch such as `features.diskless` and Motion reads
  `ctx.env.features.diskless`. The product that reads a key names it; the platform packages
  define no keys and name no product.
- **Switches come from the registry.** Each entry of the environment's registry
  (`registry/products.json`) carries that product's switches as `features`, JSON booleans
  only, like `env.features`. The gateway publishes them in `/__od/registry` in the same entry
  (`products[].features`), and the shell passes a product its own switches as
  `ctx.env.features`. Settings that are not on/off (an address, a domain) are never features:
  addresses go in the registry's `links`, next to `home`, the shell's own settings in the same
  file ([the shell](shell.md#registry)). Those two are not part of the contract: `PublicRegistry`
  has `products[].features` only, and their types live in the gateway and the shell.
- **Local development** (`@opendesignai/dev-runtime`, B6) mounts with `mode: "web"` and describes
  the local backend through `features` as well. There is no mode for local development or
  self-hosting.
- **Unknown modes are `web`.** A newer shell may add a mode; a product treats any mode it does
  not know like `web`.

#### One mount point per product

- The shell creates one route per product using `productBasePath()` (`/studios/game` for Game,
  `/<name>` otherwise), and mounts the module named by `od.app.mount.expose` there with
  `ctx.basePath` set to that basename. The route matches the full basename as written, so another letter case (`/Motion/…`) or percent-encoded letters (`/%6Dotion/…`) are
  not Motion's and show not found. The shell does not rewrite them.
- The product's own router handles every path below it, with `ctx.basePath` as its basename:
  `/motion/editor/p_1` reaches Motion's router as `/editor/p_1`.
- Navigation to another product or to a shell page goes through `chrome@1` `navigate`, with an
  absolute in-app path (`/studios/game`, `/settings/models`). Use `/settings/help` for Help,
  `/settings/about` for About and `/settings/mcp` for the MCP settings page. The gateway
  reserves `/mcp` for the MCP service.
- `od.app.nav` lets the shell build its navigation without loading the product. Each `path` is
  resolved against the base path (`/skills` → `/motion/skills`, `resolveProductPath()`); the
  shell shows `label_i18n` for its locale (the exact locale, then the same language), else
  `label`. `productBinding(manifest).nav` returns the resolved entries.
- Because every product lives under its own name, two products never share a URL prefix. The
  `/studios` prefix that Motion and Game share today goes away
  ([Motion's migration](motion-migration.md#2-urls)).

Verified in a browser (B2a, `e2e/`): two test products, each with its own React root and its
own react-router browser router (basename `ctx.basePath`), mounted by the shell's router in
Chromium, in the dev server and in a production build. Deep links, navigation inside a
product, the shell's navigation into a product's sub-paths, back and forward across products,
leave guards (kept and released), switching products and asynchronous `mount()` work, with no
nodes, subscriptions or `popstate` listeners left after unmount; a `mount()` that settles after
the product's route is gone, however late, is unmounted when it does. Two routers sharing one
`window.history` need the shell to coordinate them; without that, the tests failed in four
ways. What the shell does and what each failure looked like is in
[the shell](shell.md#two-routers-one-history). For products this adds four rules:

- **Use react-router's browser data router (`createBrowserRouter`), at the shell's major
  version** (8 today). The shell holds a back or forward that would leave the product, and
  measures how far it goes, by the position react-router writes into each history entry
  (`history.state.idx`). Another router, or an entry without that position, gives the shell
  nothing to measure: such a traversal passes unchecked, without the leave flow. So a product
  makes history entries only through its router: no `#fragment` links, no assignment to
  `location.hash`, no `history.pushState` or `history.replaceState` of its own. The shell
  warns about such a traversal in the console in development builds and records it in
  diagnostics builds;
  production builds report nothing yet. Once the shell provides `tracking@1` (B2b), it reports
  such traversals there.
- **Dispose the router in `unmount()`.** A react-router data router listens to `popstate`
  until `router.dispose()`; a product that only unmounts its React root leaves a listener that
  keeps reacting to every later URL.
- **Leave the product only through `chrome@1`.** The router resolves the product's own links
  under its basename, so other products and shell pages are reached with `chrome@1`
  `navigate`. The product's router never sees a URL outside its base path: before a back or
  forward out of the product reaches any router, the shell runs the leave flow and unmounts
  the product. Two exceptions are known: a navigation and a traversal started in the same task
  ([the shell](shell.md#two-routers-one-history), known limits), and a `mount()` that settles
  after the shell stopped waiting for it. That product creates its router on the URL of that
  moment, already outside its base path, and the shell unmounts it right after.
- **`navigate` with `replace: true` into the product's own pages is a push.** The shell's push
  reaches the product's router as a traversal; a replace would reach a product's `useBlocker`
  as a traversal of 0, which react-router answers with `history.go(0)`, a reload.

### 1.3 Host bridge

The bridge has the four methods of the desktop host contract:

```ts
type UniversalHostBridge = {
  info(): Promise<HostInfo>;
  capabilities(): Promise<HostCapabilityDescriptor[]>;
  invoke<T>(
    capability: string,
    method: string,
    params?: Record<string, unknown>,
    options?: InvokeOptions,
  ): Promise<HostInvokeResult<T>>;
  subscribe(capability: string, event: string, callback: (payload: unknown) => void): () => void;
};
type InvokeOptions = { signal?: AbortSignal; timeoutMs?: number };
type HostInvokeResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      error: { code: HostErrorCode; message: string; details?: Record<string, unknown> };
    };
```

- The `capability` argument is a capability id (`"session@1"`), so calls stay unambiguous when
  two majors of a capability coexist. `capabilities()` describes each one as
  `{ name, version, status, methods, events }` (`session` + `1.0.0` = `session@1`).
- `invoke` never throws and never rejects. An unknown capability or method returns
  `UNSUPPORTED`; a capability offered with status `unavailable` also returns `UNSUPPORTED`.
- An aborted signal returns `ABORTED` and an elapsed deadline returns `TIMEOUT`.
  Options are local to the call and outside the JSON params. See [calling with options](using-capabilities.md#cancellation-and-timeouts).
- Params, results and event payloads must survive `JSON.stringify` unchanged (no functions,
  dates, class instances, `NaN`, cycles, holes in arrays, getters or setters), with at most 64 levels of arrays and objects
  inside each other and at most 8 MiB of JSON text (`isJsonSerializable()`). Params that are not
  JSON data return `INVALID_PARAMS`; a handler's data or error that is not JSON data returns
  `INTERNAL_ERROR`. This keeps one product working under build-time composition, module
  federation and an iframe.
- `subscribe` never throws. Subscribing to an unknown event returns an inert unsubscribe.
  A callback that throws does not affect the shell or other subscribers.

Shells build bridges with `createHostBridge({ info, providers })`, which enforces these rules in
one place and passes copies of params, results (data and errors) and event payloads, read once
(a getter is never called), so neither side keeps a live reference to the other's objects;
`onCall` observers get copies of their own. `provideCapability("session@1", handlers)` type-checks
a provider against the spec. The shell creates one bridge per mounted product. See [desktop compatibility](using-capabilities.md#desktop-compatibility).

Each call gets a fresh handler context. `HostHandlerContext.signal` aborts on caller
cancellation, timeout or bridge disposal. Forward it to `fetch` and set a network deadline.
`HostBridge.dispose?.()` ends in-flight calls with `ABORTED` and releases subscriptions.
Later invocations return `UNSUPPORTED` and subscriptions are inert.

Error codes are the desktop contract's codes plus the additions below. Hosts only add codes;
products treat a code they do not know like `INTERNAL_ERROR`, so the API guard lets
`HostErrorCode` gain members (§6).

| Code                                                                                                                                                                                                 | Source                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `UNSUPPORTED`, `INVALID_PARAMS`, `UNAUTHORIZED`, `ORIGIN_DENIED`, `POLICY_DENIED`, `USER_DENIED`, `CONFLICT`, `BUSY`, `NOT_FOUND`, `VERIFICATION_FAILED`, `TIMEOUT`, `EXEC_FAILED`, `INTERNAL_ERROR` | desktop host contract                                             |
| `QUOTA_EXCEEDED`                                                                                                                                                                                     | od-platform: storage writes the browser refuses                   |
| `ABORTED`                                                                                                                                                                                            | od-platform: the caller cancelled or the host disposed the bridge |

### 1.4 Product identity

A product has one id, its manifest `name`, short and lower case: `motion`, `game`. Every place
the platform names a product uses it as is. `title` and `title_i18n` are the display name
(`OpenMotion`) and are never used as an id. `productBinding(manifest)` derives the values
below and is the one place these rules live.

| Where                                                | Value                                           | Motion          |
| ---------------------------------------------------- | ----------------------------------------------- | --------------- |
| Registry product name (`registry/products.json`)     | `name`                                          | `motion`        |
| API path: the gateway forwards `/api/<name>/*`       | `name` (`productApiPrefix()`)                   | `/api/motion/`  |
| Storage prefix (`storage@1`)                         | `name`, then `od.storage.schemaVersion`         | `od.motion.v1.` |
| Event namespace (`events@1`)                         | `name`                                          | `motion:`       |
| `HostInfo.product`, the product a bridge is bound to | `name`                                          | `motion`        |
| `data-od-product` on the mount element               | `name`                                          | `motion`        |
| Analytics product (`tracking@1`, added by the shell) | `od.tracking.product` if set, else `name`       | `motion`        |
| Message namespace (`i18n@1`, message keys)           | `name`                                          | `motion`        |
| Agent tool namespace (reserved)                      | `name`                                          | `motion`        |
| Display name (navigation, product switcher, notices) | `title_i18n` (below), else `title`, else `name` | `OpenMotion`    |
| Navigation label (`od.app.nav[]`)                    | `label_i18n` (below), else `label`              | `Motion Studio` |

`title_i18n` and `label_i18n` give the text for the shell's locale: the exact locale, else
the same language (`zh-CN` for `zh-TW`, `zh` for `zh-CN`, and back); only then the fallback.

- There is no separate service prefix: the API path is always `/api/<name>/`, which is also how
  `apps/gateway` routes (`/api/:product/*`, looked up by registry name). The gateway forwards
  path and query unchanged to the entry's `serviceUrl`, below the service URL's own path when it
  has one (`http://lb/motion` → `http://lb/motion/api/motion/…`); it refuses a `serviceUrl` with
  a query or fragment. A redirect (3xx) from the service reaches the browser as it came: the
  gateway does not follow it.
- **Reserved names.** A product lives at `/<name>`, so its name cannot be the first segment of
  a URL the platform answers itself, nor a namespace the platform keeps: `api`, `healthz` and
  `__od` (the gateway), `assets` (the shell's built files), `settings` (the shell's settings
  pages), `shell` and `common` (the platform's event and message namespaces), and `auth`, `mcp`
  and `motion-api`, which the gateway passes through as is during the migration (B5). The list
  is `RESERVED_PRODUCT_NAMES` in this package. `validateManifest` and the JSON Schema refuse a
  manifest named after one of them, the gateway refuses a registry that lists a product under
  one, and the shell drops such an entry from `/__od/registry`. Old URLs the shell
  redirects (`/editor`, …) are not reserved: a product route wins over a redirect rule.
- `od.tracking.product` is the only override. It exists to continue an analytics series that
  was recorded under another id; leave it out otherwise. Whether Motion needs it depends on the
  id its existing events carry, which B3 checks.

## 2. Capabilities v1

Each capability is versioned on its own. Methods resolve to `HostInvokeResult`; the table
shows params → `data`. `null` means "no data".

### `session@1` — account and session

| Method / event         | Params → data                                                                                                                                                   |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getAccount`           | `{ refresh? }` → `{ state, user?, workspace?, guestMode? }`                                                                                                     |
| `reportAuthFailure`    | `{ status, code?, message?, returnTo? }` → `{ handled, kind?, sessionExpired? }`: the product's own API rejected the session; the shell runs its recovery flow. |
| `savePendingIntent`    | `{ intent: { action, returnTo, idempotencyKey?, data? } }` → `null`: work to resume after sign-in (expires after 30 min).                                       |
| `readPendingIntent`    | → `{ intent \| null }`                                                                                                                                          |
| `clearPendingIntent`   | → `null`                                                                                                                                                        |
| event `accountChanged` | the new account                                                                                                                                                 |

Products never see tokens or cookies. `state` is `signed-in`, `signed-out`,
`reauth-required` or `unavailable`; treat unknown states as `unavailable`.

### `billing@1` — plan, balance and upgrade flows

| Method / event         | Params → data                                                                                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `getSummary`           | `{ refresh? }` → `{ available, plan?, balance?, quota?, mediaEntitlement? }`                                                                                                         |
| `getResolutionCap`     | `{ modelId? }` → `{ cap: "1K" \| "2K" \| "4K" \| null }`                                                                                                                             |
| `openUpgrade`          | `{ mode: "guest" \| "upgrade", hookId, triggerLabel?, returnTo?, entryId?, attribution? }` → `{ opened }` (`false` when the shell cannot show the modal)                             |
| `openCheckout`         | `{ url?, hookId?, entryId?, attribution? }` → `{ opened }`: opens pricing or billing outside the app and refreshes on return. The shell may refuse untrusted URLs (`POLICY_DENIED`). |
| event `summaryChanged` | the new summary                                                                                                                                                                      |

`openCheckout.url` leaves the app, so the shell must check it against an allowlist of billing
origins and answer `POLICY_DENIED` otherwise. The fake shell (§5) accepts in-app paths and
`https:` URLs only.

Use `attribution.campaignId` and `attribution.placement` to identify the campaign and UI placement.

### `tracking@1` — analytics

| Method  | Params → data                                                                              |
| ------- | ------------------------------------------------------------------------------------------ |
| `track` | `{ event, properties? }` → `{ accepted }`. Fire and forget; `false` means tracking is off. |
| `flush` | → `null`                                                                                   |

The shell adds the product id, device id and identity. The product id is the manifest `name`,
or `od.tracking.product` when a product sets it to continue an older series (§1.4);
`TrackEvent` has no `product` field and the shell overwrites one if a product sends it anyway.
Products own event names and property rules.

### `i18n@1` — language

| Method / event        | Params → data                                                |
| --------------------- | ------------------------------------------------------------ |
| `getLocale`           | → `{ locale }`                                               |
| `setLocale`           | `{ locale }` → `{ locale }`; `INVALID_PARAMS` if unsupported |
| `listLocales`         | → `{ locales: [{ code, label }] }`                           |
| event `localeChanged` | `{ locale }`                                                 |

Products translate their own message namespace, named by their `name`, with their own catalog,
seeded from `ctx.locale`; React products connect it with `createI18n` from
`@opendesignai/shell-sdk/react`. The namespace model and the platform's `common` namespace are
in §8, message namespaces.

### `storage@1` — per-product storage

| Method   | Params → data                                              |
| -------- | ---------------------------------------------------------- |
| `get`    | `{ key, area? }` → `{ value: string \| null }`             |
| `set`    | `{ key, value: string, area? }` → `null`; `QUOTA_EXCEEDED` |
| `remove` | `{ key, area? }` → `null`                                  |

`area` is `local` (default, survives restarts) or `session` (the tab). Keys match
`^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`. The shell writes each key as
`od.<product>.v<schemaVersion>.<key>`, so products cannot read each other's data:

- `<product>` is the product id, the manifest `name` (§1.4).
- `<schemaVersion>` is the manifest's `od.storage.schemaVersion`, 1 when absent. Bump it when
  stored data changes incompatibly. Each version has its own namespace.
- `storageKey(product, key, schemaVersion)` is the only place the format is defined:
  `storageKey("motion", "drafts", 2)` → `od.motion.v2.drafts`.
- The format, `od.` prefix included, is decided. Like the product id it cannot change once users
  have saved data; changing it would take a one-time migration of existing keys.

Products sharing an origin never touch localStorage, sessionStorage or cookies directly.

The optional `od.storage.legacyKeys` lists same-origin keys as `{ key, legacy, area? }`.
Both keys use the same area (default `local`). For prefixes, end both strings with `*` so the
same suffix replaces both stars. The target prefix follows the storage key pattern
above. Legacy keys under `od.` are reserved, and each legacy key in an area belongs to one product.
On a missing `get`, a provider that supports migration uses the first matching entry to
copy the old value and retain its source. The shell disables conflicting legacy rules in the
same area and keeps a migration marker so `remove` prevents a later copy of that value.

### `projects@1` — the open project

| Method / event        | Params → data                                  |
| --------------------- | ---------------------------------------------- |
| `getActive`           | → `{ project: { id, title?, href? } \| null }` |
| `setActive`           | `{ project \| null }` → `null`                 |
| event `activeChanged` | `{ project }`                                  |

Lets the frame show the open project without importing product code. Project data stays in
the product's service. `href` is optional; when present it must be an in-app path
(`isInAppPath()`, as `chrome@1` `navigate.to`), else `setActive` returns `INVALID_PARAMS`.

### `chrome@1` — frame and navigation

Products that render their own navigation bar can provide two empty elements in the same
header inside the mount root, with `data-od-header-slot="brand"` and
`data-od-header-slot="actions"`. The shell can render its brand and product switcher in
the first slot and its Settings, Pricing and account controls in the second. On that
product's route the combined header replaces the shell's separate header and breadcrumb.
Keep the slots visible and in flow, and let the shell own their contents. Hosts that do
not support the slots leave them empty, and products should collapse empty slots.
The shell's skip link focuses the product's visible main landmark when present. Routes without
one can provide a neutral content container with `data-od-content` after the header. The shell
supplies that container's main role while the route has no visible main landmark. Products own
the slots and the container, and the shell owns the styling of the inserted controls.

| Method / event            | Params → data                                                                                                          |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `navigate`                | `{ to, replace? }` → `null`. `to` is an absolute in-app path: another product or a shell page.                         |
| `back`                    | `{ fallback? }` → `null`                                                                                               |
| `openSettings`            | `{ section?, provider?, source? }` → `null` (`account`, `subscription`, `models`, `providers`, `mcp`, `appearance`, …) |
| `requestSignIn`           | `{ mode?: "account" \| "guest", returnTo?, intent?, hookId?, entryId?, popup?: boolean }` → `{ started }`              |
| `setTitle`                | `{ title \| null }` → `null`. The only way to change `document.title`.                                                 |
| `setLeaveGuard`           | `{ guard: { message } \| null, id? }` → `null`                                                                         |
| `confirmLeave` (optional) | `{ requestId }` → `null`                                                                                               |
| event `leaveRequested`    | `{ reason: "navigate" \| "unmount" \| "close", requestId? }`                                                           |

Mounted Game advertises `chrome` version `1.1.0` for popup sign-in. Check the descriptor
before using `popup: true` because older shells can ignore the field and navigate. Call
`requestSignIn` directly from the click handler. Without the option, the existing login
flow returns when started. With it, the opener stays in place and `started: true` means
the shell verified the new account and workspace. Resume the pending action once, either
from memory or by reading and clearing the optional intent saved on successful login.
A browser can report a live popup as closed when the identity provider isolates its window.
The shell keeps listening for that attempt until a result, cancellation, retry or timeout.
A new popup request can replace a disconnected attempt before verification starts.
The bridge resolves failures with `USER_DENIED` for explicit cancellation or retry, `POLICY_DENIED`
for a blocked popup, `TIMEOUT` after five minutes, `VERIFICATION_FAILED` for an unverified
login, `BUSY` for an unavailable guest or concurrent attempt, or `ABORTED` on disposal.
Hosts without popup support can return `UNSUPPORTED`.

Settings sections belong to the shell. During the pilot the `mcp` section only holds a link to
Motion's MCP setup page, `/motion/mcp-setup`; who owns MCP setup in the end is decided with C6.
`appearance` holds the theme switch (§4, theme and tokens).

In-app paths: every path a product hands the shell to go to later (`navigate.to`,
`back.fallback`, and `returnTo` in `requestSignIn`, `savePendingIntent`, `reportAuthFailure`
and `openUpgrade`) must pass `isInAppPath()`: a single leading `/`, no backslash, whitespace or
control character, and no empty or dot segments, so it cannot resolve to `//other.host`. Shells
answer anything else with `INVALID_PARAMS`.

Guards belong to the calling product and a non-empty `id` (omit it for the default slot).
Passing `guard: null` clears that slot. After all saves finish, confirm the `requestId` from
`leaveRequested` to leave immediately. Ignore `CONFLICT` for stale or foreign ids. If the
event lacks an id or confirmation returns `UNSUPPORTED`, clear all slots to proceed.
Outside React, use `confirmLeave(sdk, requestId)` from `@opendesignai/shell-sdk` for typed
confirmation of leave requests.
After `LEAVE_GUARD_TIMEOUT_MS` (10 s), the shell prompts if there are unconfirmed guards.
Confirmation during browser `beforeunload` is synchronous.

### `events@1` — publish and subscribe

| Method / subscription                           | Params → data                              |
| ----------------------------------------------- | ------------------------------------------ |
| `publish`                                       | `{ topic, payload? }` → `{ delivered }`    |
| `bridge.subscribe("events@1", topic, callback)` | receives each payload published to `topic` |

Replaces custom events on `window`. Topics are `<namespace>:<name>`
(`^([a-z][a-z0-9-]*):([a-z0-9][a-z0-9.-]*)$`). A product publishes only under its own name
(`motion:agents-changed`; anything else is `POLICY_DENIED`) and may subscribe to any topic.
The `shell` namespace is reserved for the shell. Events internal to one product do not need
the bridge, but must not go through `window` either.

### `models@1` (optional) — model catalog

| Method / event         | Params → data                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `listModels`           | `{ kind?, refresh? }` → `{ status, gateway?, models: [{ id, provider, modelId, label, kind, enabled }], defaults }` |
| event `catalogChanged` | `null`                                                                                                              |

`status` is `ready`, `empty`, `auth-required` or `unavailable`. List `models@1` under
`optionalCapabilities`. Use `gateway: "mock"` and mock implementations of `billing@1` and
`session@1` only for local development and tests.

### Test-only view probe (`viewProbe@1`)

Build or run the shell with `VITE_OD_VIEW_PROBE=1` explicitly set. Ordinary production builds
do not offer this capability or write any probe attributes; there is no URL opt-in. Products
must not list it as a required capability or depend on it to render a page.

The SDK exposes `sdk.reportView?.({ href, view: { route, params } })` when the capability is
offered. Older SDKs may use `sdk.available("viewProbe@1")` and
`sdk.bridge.invoke("viewProbe@1", "reportView", { href, view })` for mixed-version
compositions. `href` is the committed pathname, search and hash, including the product
basename. `route` is a stable semantic identifier; `params` is a JSON object of route
parameters, never account data, error messages, or credentials. The shell binds the product
name to the calling mount; products never write the attributes directly.

Report after the view has committed and its first route-defining data load has settled
(success or failure). For product views, the shell also waits for the mount and the startup cover to release. Use `view: null` while the same URL is loading again or when the reporting
surface unmounts. On URL changes the shell clears the previous report synchronously, before
the destination renders; calls from a departed mount or a different URL are ignored. Stable
means the route and its initial data state are known, not that every image, animation,
background request or media asset has finished.

The recorder reads these fields atomically from `document.documentElement.dataset`:

| Dataset property | Meaning                                                |
| ---------------- | ------------------------------------------------------ |
| `odViewStable`   | `"true"` iff a settled report is present               |
| `odViewProduct`  | Product short name (or `shell` for a shell-owned view) |
| `odViewRoute`    | Semantic route id                                      |
| `odViewParams`   | JSON object encoded as a string, `"{}"` if empty       |

All four properties are absent while a route is pending or not instrumented. Do not treat a
missing report as the registry home. The actual registry home redirects to a product; only an
empty registry renders the shell's own home.

| Owner                | Route                                        | Parameters / settling point                                                                                                                                                        |
| -------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| shell                | `home`                                       | Empty registry, `{}`                                                                                                                                                               |
| shell                | `settings`                                   | `section`: account, subscription, models, appearance, privacy, mcp, help, about; `{}` for settings index. Account/subscription wait for account summary; models waits for catalog. |
| shell                | `not-found`, `registry-unavailable`, `error` | `{}`, committed fallback                                                                                                                                                           |
| motion               | `editor`                                     | `projectId` (resolved project), or `{}` for a resolved project-less editor; the opening gate has released                                                                          |
| motion               | `editor-error`                               | `kind` and, if requested, `projectId`; route resolution failed and the recovery UI is rendered                                                                                     |
| motion               | `home`                                       | `{}`, Motion Studio landing; first template page/catalog or failure                                                                                                                |
| motion               | `explore`                                    | `{}`, Explore discovery; initial template page or failure                                                                                                                          |
| motion               | `settings`                                   | `section`: mcp (MCP setup integration data), brand-kit (when enabled; the visible official catalog or private kit list, or failure). Account/billing/etc. belong to the shell.     |
| alpha (test fixture) | `home`, `editor`                             | `{}` or editor `projectId`                                                                                                                                                         |

Other routes/products do not report yet. To exercise a real Motion composition locally, build
the Motion package first, then run
`VITE_OD_VIEW_PROBE=1 pnpm compose:motion --motion-dir /path/to/openmotion --out-dir .compose/probe-dist`.
Run the local mock tests with
`OD_SMOKE_VIEW_PROBE=1 OD_SMOKE_SHELL_DIR=.compose/probe-dist pnpm e2e:motion --grep "Motion reports"`.
Motion uses UUID project IDs (plus its special local `project` ID); sample `p_42` illustrates the
shape, not a valid Motion project.

### Using capabilities from product code

How product code reaches these capabilities, with `connectShell`, the React entry and the
adapters, is in [Using capabilities from product code](using-capabilities.md).

## 3. Negotiation

`negotiate(manifest, { specVersion, capabilities })` is a pure function the shell, the
registry pipeline and the contract tests share. It follows the table in the architecture plan:

| Case                                                                     | Result                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A required capability is missing, or offered at another major            | `load: false`, `outcome: "missing-required-capabilities"`, listed in `missingRequired`. The product's route shows a notice; other products are unaffected.                                                                              |
| An optional capability is missing                                        | `load: true`, listed in `missingOptional`; the product hides those features.                                                                                                                                                            |
| The shell offers capabilities the product did not declare                | Ignored; listed in `ignoredHostCapabilities`.                                                                                                                                                                                           |
| The manifest has fields or entry points the shell does not know          | Ignored, the rest loads; listed in `ignoredFields` (`author`, `od.superAgentModes`, …).                                                                                                                                                 |
| The shell does not know the mount entry version (`od.app.mount.version`) | `load: false`, `outcome: "unsupported-mount-version"`, the version in `unsupportedMountVersion`. The mount entry is how the product appears at all, so unlike other entry points it is not skipped; the product's route shows a notice. |
| The manifest `specVersion` is above the shell's                          | `load: false`, `outcome: "unsupported-spec-version"`. The registry keeps the last usable version.                                                                                                                                       |
| An unknown capability or method is invoked at runtime                    | The bridge returns `UNSUPPORTED`; nothing throws.                                                                                                                                                                                       |

Also: an invalid manifest gives `outcome: "invalid-manifest"` with `problems`; a capability
offered with status `unavailable` counts as missing; one offered as `degraded` counts as present
and is listed in `degraded`; a capability listed as both required and optional is required.

The registry pipeline runs the first row before it moves a version pointer, and does not move
it when a required capability is missing.

## 4. Global side effects

Products share one document with the shell and with each other. A product must not change:

1. **The shell's global styles.** No rules on `html`, `body` or `:root`, no global preflight
   (`*`, `::before`, bare element selectors such as `h1` or `button`), no inline styles,
   classes or other attributes (`data-theme`) on `<html>` or `<body>`. Scope every rule to
   the product root (`[data-od-product="motion"] …`, `@scope ([data-od-product="motion"])`,
   or class names from a Tailwind `prefix(…)` build without preflight). Design tokens come
   from the shell as CSS variables. Product stylesheets must also avoid document-wide
   at-rules such as `@import`, `@font-face` and `@view-transition`. Product `@keyframes`
   rules must use a nonempty suffix in their manifest namespace (`<name>-*`). The `od-*`
   namespace belongs to the shell. Keyframe names apply document-wide, including inside
   `@scope` or a product layer. The same rule applies to `@-webkit-keyframes` and quoted names.
2. **`document.title` and document metadata.** Use `chrome@1` `setTitle`. Products must not
   render `<title>` or `<meta>` tags. React 19 hoists them into the document head, outside the
   product root.
3. **`<html lang>` (and `dir`).** The shell owns the language; read `ctx.locale` and
   `i18n@1`. Do not let an i18n provider write `lang`, the title or `<meta>` tags.
4. **The page itself.** Products must not reload the page: no `location.reload()`, no
   assignment to `location` to start over, and no listener for `vite:preloadError`. When a
   lazily loaded chunk fails after a deploy, the shell shows a refresh notice and attempts
   one automatic reload per tab. Later failures reach the caller. A product that needs
   fresh code asks the user to reload.
5. **`document.body`.** A product renders inside its mount element only. Portals (menus,
   dialogs, toasts, tooltips) go into a container inside `el`, not into `document.body`:
   outside `el` they lose the product's scope and theme markers (theme and tokens, below),
   and every node there is a global side effect.

Use `storage@1` for storage writes. Release global window and document listeners, timeouts,
and intervals at unmount. Keep `history.pushState()` and `replaceState()` within `ctx.basePath` and use
`chrome@1` `navigate` to cross product boundaries. The document-wide custom element
registry belongs to the host.

Section 5 describes the contract tests. Stylesheets the shell owns carry `data-od-host`.
The tests attribute every other stylesheet in the document to the product.

### Cascade layers

- The shell declares the `od` layer before any stylesheet loads (`<style>@layer od;</style>`
  first in `<head>`), so `od` is the first layer and every other layer wins over it. Its own
  styles are inside it, in this order: `od.theme`, `od.base`, `od.components`,
  `od.utilities`.
- **`od` is the shell's alone.** Products never declare it and never write into it: no
  `@layer od` or `od.*` block, no `@import … layer(od…)`. A product rule there would rank with
  the shell's base and could reorder its sublayers.
- `od.base` holds the only preflight and the design system's base styles. **Products carry no
  preflight**: their styles, layered (`theme`, `base`, `components`, `utilities` of a Tailwind
  build) or not, come after `od` and win over the shell's base inside the product root, while
  the scoping rules above keep them out of the shell's frame.
- The shell's class names start with `od-` (`od-frame`; its Tailwind build uses `prefix(od)`,
  so utilities are `od:flex`). Product class names need no prefix.
- Tailwind CSS 4 in a product: import `tailwindcss/theme.css` with `theme(reference)` and
  `tailwindcss/utilities.css`, not `tailwindcss` (which brings the preflight and puts the theme
  on `:root`), and use the shell's tokens (`text-(--od-color-accent)`). Tailwind 4 also emits a fallback for browsers without `@property`,
  `@layer properties { @supports (…) { *, ::before, ::after, ::backdrop { … } } }`; its `*`
  rule is global, `globals.styles` fails on it, and `@tailwindcss/vite` cannot turn it off.
  Remove it in the build. The browsers it serves are below Tailwind 4's own baseline.
  See the [shell and fixture builds](shell.md#styles).
- Product `@property` rules must use a nonempty suffix in their manifest namespace
  (`--<name>-*`) and declare `inherits: false`. The `--od-*` namespace belongs to the
  shell. Registrations apply document-wide, including inside `@scope` or a product layer.
  If Tailwind emits shared registrations such as `--tw-shadow`, rewrite the registration,
  declarations and references together in the build or omit the utility.

### Theme and tokens

The shell owns the theme and the design tokens. Products read them and never define or set
them.

- **Root attributes.** The shell writes `data-od-ui` and `data-theme` on `<html>`. Every token,
  `--od-*` and the transitional `--motion-*` aliases, is defined under `:where([data-od-ui])`,
  not on `:root`: the embedded form and documents in an iframe then reuse the same tokens on
  a subtree by putting `data-od-ui` on its root. The `:where()` adds no specificity.
- **`data-theme` is `light` or `dark`.** The shell always writes the computed value and never
  leaves it out; Motion's `paper` is retired. The user's preference (`system`, `light` or
  `dark`) is the shell's to keep and is not written to the DOM. `meta[name=theme-color]` and
  `color-scheme` are the shell's too.
- **Defaults.** `web` defaults to `dark`; `embedded` follows the system, as Motion does today.
  They are aligned when Game joins.
- **Products read `<html data-theme>` and never write it.** The switch is in the shell's
  appearance settings; a product that offers one opens them with `chrome@1`
  `openSettings({ section: "appearance" })`. There is no `theme@1` capability and no event: a
  product that needs to know when the theme changes watches the attribute (a
  `MutationObserver`).
- **Product markers stay on the product.** A product's own scope attributes (Motion's
  `data-motion-ui`, `data-motion-studio`) go on its mount root: `el`, or the product's own root
  element inside it. A product that styles by theme copies `data-theme` to that root and keeps
  it in step. The shell writes no product's attribute on `<html>`.
- Token variables are named `--od-*` (`--od-color-accent`). During the migration, existing
  Motion names resolve through the [alias table](../apps/shell/src/styles/motion-token-aliases.css).
  B3 checks alias coverage. Motion migrates the callers in batches after B4, then the shell
  removes the aliases. See [Motion's migration](motion-migration.md#3-b3-theme-migration).

## 5. Contract tests

Products run the platform's contract tests in their own CI, from the contract package's
`testing` entry: `checkProduct({ manifest, load })` mounts the
product in a fake shell, exercises it and unmounts it. After a successful first cycle it
mounts and unmounts the loaded module again on a fresh element. It returns a `ContractReport`.
`assertContract()` throws with one line per failed check. See [contract tests](contract-tests.md)
for setup, options, checks and detection limits.

Host implementations can run `checkHost(bridge)` from the same entry point. It returns a
`HostCheckReport` with the result of each probe. Use an isolated product bridge. The optional
`storage` adapter seeds a legacy key and reads the backing store so the check can verify the
physical key, the copied value and removal.

## 6. Versioning

- **Envelope:** manifest skeleton fields, the mount signature, the four bridge methods and
  `MountContext` fields are additive-only.
- **Capabilities:** methods and events are added within a major, never changed or removed. A
  redesign ships as a new major (`session@2`) next to the old one; products move at their own
  pace and a shell offers both while anyone needs the old one.
- **`specVersion`:** bumps only for incompatible envelope changes.
  A shell accepts every `specVersion` up to its own. `compareSpecVersions()` returns
  `Math.sign(Number(a) - Number(b))` for positive decimal integer strings and `NaN` for
  malformed strings. Rounding can equate adjacent integers, and two infinities return `NaN`.
  Exact integer comparison would change negotiation at those boundaries (see [follow-ups](#follow-ups)).
- **Packages:** pre-release (`0.x-alpha`) during the pilot, published as `@opendesignai/*`
  under the `alpha` dist-tag. Each API change needs a new prerelease; never reuse a published
  version to identify different package contents. Verify exact shared-package peer ranges
  with the old and new hosts before activating a product on the new version.
- **API guard:** `packages/*/api/*.api.d.ts` hold the built declarations of every published
  entry point (`@opendesignai/contracts`, `@opendesignai/contracts/testing`,
  `@opendesignai/shell-sdk`, `@opendesignai/shell-sdk/react`), formatted, one file per entry and
  split by source module where an entry would pass the 800-line budget. `scripts/check-api.ts` runs in `pnpm check` and CI:
  1. The build must match the committed snapshots, so every API change shows up in review.
     After an intended addition run `pnpm api:update` and commit the snapshots.
  2. The build is compared with the snapshots on the base commit: in CI the pull request's base
     (or the previous `main` on a push), locally the merge base with `origin/main`. A removed
     export, a changed declaration, a removed member or a new required member fails, subject to
     the exceptions below. New exports, new optional members (`name?:`, at any depth) and new
     optional trailing parameters (of a function, of an interface method and of a property of
     function type, at any depth) pass. Optional trailing parameters use `name?:`
     or array rest (`...more: T[]`). Other rest types, including tuples (`...more: [at: number]`),
     count as required. Of an overloaded method or function, only the last overload may gain
     parameters: one added to an earlier overload can take calls that a later one answered.
     Union member order is ignored. "At any depth" follows properties whose type is an object
     literal or an array of one (`{ … }[]`, `Array<{ … }>`, their `readonly` forms, nested): an
     array element gains optional members like any object type, so `items: { id: string }[]` may
     become `items: { id: string; label?: string }[]`. Other types, and the parameters and
     return types of functions and methods, are compared as written; so are a function type in a
     union, as an array element, as a parameter or as a return type, and the methods of a class.
  3. Independently, retrieve the most recently published version of **each** package from
     the public npm registry by publication time (including prereleases), and compare with
     the declarations in its exact tarball using the same additive-only rules. A local tag
     does not count as publication, so the release workflow cannot compare an unpublished
     candidate with itself. Missing publication records, unavailable tarballs or missing
     declarations fail the check. Existing package export mappings must remain unchanged;
     the manifest schema may gain optional properties in open objects and new definitions,
     but existing constraints must be preserved. A first publication requires an explicit
     reviewed bootstrap procedure rather than skipping this gate.

  `pnpm api:update` refuses to write snapshots if either compatibility check fails, so
  breaking changes are blocked by CI, not by review. `api:update` is only for additions.

  Consequences: a method, event or field added to an existing capability within its major is
  declared optional (`name?:`), since older shells and products do not have it.

  `CapabilityRegistry` in `@opendesignai/contracts` can gain required top-level keys for new
  capabilities and new majors. It maps each capability ID to its spec. The guard still applies
  its usual rules to existing keys and their types.

  Widening a union is a breaking change, except for the open unions: output unions for which this
  document tells products how to treat a value they do not know. They may gain members within a
  major; removing a member still fails.

  | Open union      | Unknown values are treated as | Rule in         |
  | --------------- | ----------------------------- | --------------- |
  | `HostErrorCode` | `INTERNAL_ERROR`              | §1.3            |
  | `RuntimeMode`   | `web`                         | §1.2            |
  | `SessionState`  | `unavailable`                 | §2, `session@1` |
  | `CheckId`       | `unknown`                     | §6 below        |

  Use a default branch for unfamiliar `CheckId` values. Use `unknown` as the display category,
  preserve the reported id and diagnostics, and use `status`, `severity` and `ContractReport.ok`
  to report failures. `checkProduct()` never reports `unknown` itself.

  The guard looks up both exceptions by entry point and exported type name in
  `scripts/lib/api-diff.ts`. `HostErrorCode`, `RuntimeMode` and `SessionState` belong to
  `@opendesignai/contracts`; `CheckId` belongs to `@opendesignai/contracts/testing`. A union joins
  `WIDENABLE_UNIONS` only with a fallback rule documented here. `models@1` `status` and
  `NegotiationOutcome` are closed. `leaveRequested.reason` stays closed to `navigate`, `unmount`
  and `close`. Add an optional field for finer distinctions. Keep `gateReason` closed by sending
  `other` for new reasons and putting the detail in a new optional field.

### Follow-ups

- Export a Standard Schema v1 (`~standard`) adapter over `validateManifest()`.
- Consider optional metadata for models (`contextWindow`, `modalities`), billing and
  storage as needs emerge. Export new types or helpers for these additions as needed.
- Add optional `LocaleOption.dir` when consumers need text direction from the locale list.
- Review the compatibility impact of changing `specVersion` comparison to exact integers.

## 7. Not in v1

- **Super Agent entry points** (composer options, tools, artifact cards, panel), **Agent
  tools and the MCP contract**: added later as new entry points, i.e. new optional manifest
  fields, each with its own version. Shells that do not know them ignore them.
- **Theme** (light/dark) and **diagnostics**: no capability yet; products read the shell's
  tokens as CSS variables and the theme from `<html data-theme>` (§4).
- **UI components** (entitlement gates, model avatars, settings primitives): UI cannot cross a
  JSON bridge; they belong in a shared UI package.
- **Prompts and dialogs** (toasts, confirmations): UI as well, so they go into the design
  system or the shared UI package. A capability is added later only if the shell has to own
  them, for example to queue dialogs across products.

## 8. Migrating from the shell modules

How Motion's imports of the shell's modules move to `@opendesignai/shell-sdk/react`, symbol by
symbol, is in [Motion's migration](motion-migration.md#1-moving-off-the-shell-modules). The
namespace rules below are part of the contract.

### Message namespaces

- The shell owns the language: it chooses it, passes it as `ctx.locale`, announces changes
  with `localeChanged`, and is the only one to write `<html lang>`.
- Each product owns one message namespace, named by its `name`; the manifest has no separate
  field for it, and names are unique, so namespaces are too. Its messages ship in the product
  package and load per locale on demand; the product translates with its own catalog and
  runtime, which `createI18n` connects to the shell's language. The shell uses the namespace for
  tooling such as message extraction; it does not load product messages. Navigation labels
  come from the manifest (`label_i18n`), so the shell shows them without loading the product.
- The platform owns two namespaces: `common`, strings every product uses (actions, units,
  errors), and `shell`, the frame's own strings, which products do not use.
- During the pilot there is no way to read `common`: a product keeps the few common strings it
  needs in its own namespace. How `common` reaches products is decided when Game joins (§10).

## 9. Motion's URL migration

Where each of Motion's current URLs goes under `/motion`, and who owns each page, is in
[Motion's migration](motion-migration.md#2-urls).

## 10. Open questions

See [contract open questions](contract-open-questions.md) for pilot decisions and remaining questions.
