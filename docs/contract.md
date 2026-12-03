# Platform contract (v1, pre-release)

This is the contract between the od-platform shell and openX product apps (Motion, Game,
…). It lives in two packages:

| Package                          | What it holds                                                                                                                             |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `@open-design/contracts`         | Manifest types and validation, the host bridge, capability definitions, negotiation, the manifest JSON Schema. Zero runtime dependencies. |
| `@open-design/contracts/testing` | Contract tests a product runs in its own CI: a fake shell and `checkProduct()`.                                                           |
| `@open-design/shell-sdk`         | A typed layer over the bridge that product code calls. Depends only on `@open-design/contracts`.                                          |
| `@open-design/shell-sdk/react`   | React adapters for products moving off the shell's modules (§8). React is a peer dependency.                                              |

Status: `0.1.0-alpha.0`. The contract stays pre-release while Motion is the only product on
it; it gets a stable version after Game joins as the second one. The packages are distributed
through the public npm registry under the `@open-design` scope with the `alpha` dist-tag:
install them with `pnpm add @open-design/contracts@alpha @open-design/shell-sdk@alpha`. CI will
publish them with npm trusted publishing (OIDC); that is not configured yet. License: Apache-2.0.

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
        { "path": "/", "label": "Motion Studio" },
        { "path": "/skills", "label": "Skills" },
        { "path": "/brand-kit", "label": "Brand Kit" }
      ],
      "i18n": { "namespace": "motion" }
    },
    "tools": { "namespace": "motion" }
  }
}
```

The same manifest is `packages/contracts/examples/motion.open-design.json`; a test validates it
with both validators and negotiates it. Motion's pages all live under `/motion` now (§1.2); how
its current URLs move is in §9.

| Field                      | Rule                                                                                                                                                                                                                                                                                         |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `specVersion`              | Positive integer string. A shell refuses manifests above the highest version it supports.                                                                                                                                                                                                    |
| `name`                     | `^[a-z][a-z0-9-]*$`, at most 64 characters. The product id, short and the only one: `motion`, `game` (§1.4).                                                                                                                                                                                 |
| `title`                    | Optional. Non-empty string: the display name, `OpenMotion`. Shown to people only, never used as an id.                                                                                                                                                                                       |
| `title_i18n`               | Optional. The display name per locale, `{ "zh-CN": "…" }`: an object of strings with at least one entry. Falls back to `title`.                                                                                                                                                              |
| `version`                  | Non-empty string: the product package version.                                                                                                                                                                                                                                               |
| `od.kind`                  | Always `"product"`.                                                                                                                                                                                                                                                                          |
| `od.capabilities`          | Required capabilities, as `name@major`. Required field; use `[]` for none. No duplicates.                                                                                                                                                                                                    |
| `od.optionalCapabilities`  | Capabilities the product uses when offered and hides features for otherwise. No duplicates.                                                                                                                                                                                                  |
| `od.app.mount`             | Required when `od.app` is present: the product's one mount entry, `{ expose, version }` (§1.2). `expose`: the module exporting `mount`, as a package export subpath (`./App`); under module federation the same name is the exposed module. `version`: the mount entry version, `"1"` today. |
| `od.app.nav`               | Optional. Navigation entries the shell shows for the product, in order, each `{ path, label }`. `path` is relative to the product's `basePath`: `/` or static segments (`/brand-kit`). `label` is a message key (1–128 characters) in the product's namespace.                               |
| `od.app.i18n.namespace`    | Optional. The product's message namespace (§2, `i18n@1`). `^[a-z][a-z0-9-]*$`.                                                                                                                                                                                                               |
| `od.tools.namespace`       | Optional, reserved. Namespace of the product's Agent tools; the shell does not read it yet.                                                                                                                                                                                                  |
| `od.tracking.product`      | Optional. Overrides the product id the shell adds to analytics events, to continue an existing series; defaults to `name`.                                                                                                                                                                   |
| `od.storage.schemaVersion` | Optional. Integer from 1: the schema version in every storage key (§2, `storage@1`); defaults to 1.                                                                                                                                                                                          |

Optional fields are checked only when present. Every other field is allowed and ignored by a
shell that does not know it. Super Agent modes and other entry points arrive later as new
optional fields, each with its own version; a shell that does not know one ignores it. The
mount entry is the exception: a shell that does not know `od.app.mount.version` does not load
the product (§3). A product without `od.app` has no user interface, and the shell creates no
route for it.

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
tool namespaces (`od.tools` only holds the namespace).

- Validate in code with `validateManifest(value)` (returns problems with paths) or
  `isProductManifest(value)`.
- Editors and other tools can use the JSON Schema shipped as
  `@open-design/contracts/schema/product-manifest.v1.json`. A test keeps the schema and
  `validateManifest` in agreement.

A capability id is `name@major`. Names are lower camel case segments separated by dots
(`session`, `atom.installComponent`); the major is 1–999999999.

### 1.2 Mount entry

A product's entry module exports `mount`:

```ts
import type { MountContext, MountHandle } from "@open-design/contracts";

export function mount(el: HTMLElement, ctx: MountContext): MountHandle | Promise<MountHandle>;
```

- The shell creates `el`, sets `data-od-product="<name>"` on it, and calls `mount`. The product
  renders inside `el` only, owns its React root and its router, and returns `{ unmount() }`.
- `unmount()` (sync or async) removes everything the product rendered, inside and outside
  `el`, and releases every bridge subscription.

`MountContext`:

| Field      | Meaning                                                                                                                                                                                           |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bridge`   | The host bridge, bound to this product (storage prefix, event namespace, tracking product id).                                                                                                    |
| `basePath` | Always `/<name>`, e.g. `/motion`: the product's router uses it as its basename (see below). Navigation outside it goes through `chrome@1`.                                                        |
| `locale`   | BCP 47 locale chosen by the shell. Products never negotiate the language; changes arrive as `i18n@1` `localeChanged`.                                                                             |
| `env`      | `{ mode, features }`. `mode` is `web`, `desktop` or `embedded` (treat unknown modes as `web`); `features` are the shell's feature switches (absent key = off). Fixed for the lifetime of a mount. |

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
- **Local development** (`@open-design/dev-runtime`, B6) mounts with `mode: "web"` and describes
  the local backend through `features` as well. There is no mode for local development or
  self-hosting.
- **Unknown modes are `web`.** A newer shell may add a mode; a product treats any mode it does
  not know like `web`.

#### One mount point per product

- The shell creates one route per product, `/<name>/*`, and mounts the module named by
  `od.app.mount.expose` there with `ctx.basePath` set to `/<name>` (`productBasePath()`).
- The product's own router handles every path below it, with `ctx.basePath` as its basename:
  `/motion/editor/p_1` reaches Motion's router as `/editor/p_1`.
- Navigation to another product or to a shell page goes through `chrome@1` `navigate`, with an
  absolute in-app path (`/game`, `/settings/models`).
- `od.app.nav` lets the shell build its navigation without loading the product. Each `path` is
  resolved against the base path (`/skills` → `/motion/skills`, `resolveProductPath()`); the
  shell translates `label` in the product's namespace. `productBinding(manifest).nav` returns
  the resolved entries.
- Because every product lives under its own name, two products never share a URL prefix. The
  `/studios` prefix that Motion and Game share today goes away (§9).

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
  ): Promise<HostInvokeResult<T>>;
  subscribe(capability: string, event: string, callback: (payload: unknown) => void): () => void;
};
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
- Only capability ids, method names and JSON data cross the bridge: params and results must
  survive `JSON.stringify` (no functions, dates, class instances, `NaN`, cycles). Params that
  are not JSON return `INVALID_PARAMS`. This keeps one product working under build-time
  composition, module federation and an iframe.
- `subscribe` never throws. Subscribing to an unknown event returns an inert unsubscribe.
  A callback that throws does not affect the shell or other subscribers.

Compatibility with the desktop host contract: its `HostInvokeResult`, `HostErrorCode` and
`HostCapabilityDescriptor` are assignable to the types here, and a desktop bridge fits apart
from `info()`; a type test (`packages/contracts/src/desktop-compat.test.ts`, run by
`pnpm typecheck`) keeps it so. Two differences are deliberate (keeping them is open, §10):
`info()` returns `HostInfo` (with the bound `product` and `specVersion`) instead of the desktop
`HostRuntimeInfo`, and the `capability` argument is a capability id (`session@1`) where the
desktop passes a bare name. `QUOTA_EXCEEDED` also makes a result from here unassignable to the
desktop type.

Shells build bridges with `createHostBridge({ info, providers })`, which enforces these rules in
one place and passes copies of params, results and event payloads, so neither side keeps a
live reference to the other's objects. `provideCapability("session@1", handlers)` type-checks
a provider against the spec. The shell creates one bridge per mounted product.

Error codes are the desktop contract's codes plus the additions below. Hosts only add codes;
products treat a code they do not know like `INTERNAL_ERROR`.

| Code                                                                                                                                                                                                 | Source                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `UNSUPPORTED`, `INVALID_PARAMS`, `UNAUTHORIZED`, `ORIGIN_DENIED`, `POLICY_DENIED`, `USER_DENIED`, `CONFLICT`, `BUSY`, `NOT_FOUND`, `VERIFICATION_FAILED`, `TIMEOUT`, `EXEC_FAILED`, `INTERNAL_ERROR` | desktop host contract                           |
| `QUOTA_EXCEEDED`                                                                                                                                                                                     | od-platform: storage writes the browser refuses |

### 1.4 Product identity

A product has one id, its manifest `name`, short and lower case: `motion`, `game`. Every place
the platform names a product uses it as is. `title` and `title_i18n` are the display name
(`OpenMotion`) and are never used as an id. `productBinding(manifest)` derives the values
below and is the one place these rules live.

| Where                                                  | Value                                           | Motion          |
| ------------------------------------------------------ | ----------------------------------------------- | --------------- |
| Registry product name (`registry/products.json`)       | `name`                                          | `motion`        |
| API path: the gateway forwards `/api/<name>/*`         | `name` (`productApiPrefix()`)                   | `/api/motion/`  |
| Storage prefix (`storage@1`)                           | `name`, then `od.storage.schemaVersion`         | `od.motion.v1.` |
| Event namespace (`events@1`)                           | `name`                                          | `motion:`       |
| `HostInfo.product`, the product a bridge is bound to   | `name`                                          | `motion`        |
| `data-od-product` on the mount element                 | `name`                                          | `motion`        |
| Analytics product (`tracking@1`, added by the shell)   | `od.tracking.product` if set, else `name`       | `motion`        |
| i18n namespace                                         | `od.app.i18n.namespace`, set to `name`          | `motion`        |
| Agent tool namespace (reserved, not read by the shell) | `od.tools.namespace`, set to `name`             | `motion`        |
| Display name (navigation, product switcher, notices)   | `title_i18n[locale]`, else `title`, else `name` | `OpenMotion`    |

- There is no separate service prefix: the API path is always `/api/<name>/`, which is also how
  `apps/gateway` routes (`/api/:product/*`, looked up by registry name).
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

| Method / event         | Params → data                                                                                                                                                          |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getSummary`           | `{ refresh? }` → `{ available, plan?, balance?, quota?, mediaEntitlement? }`                                                                                           |
| `getResolutionCap`     | `{ modelId? }` → `{ cap: "1K" \| "2K" \| "4K" \| null }`                                                                                                               |
| `openUpgrade`          | `{ mode: "guest" \| "upgrade", hookId, triggerLabel?, returnTo?, entryId?, attribution? }` → `{ opened }` (`false` when the shell cannot show the modal)               |
| `openCheckout`         | `{ url?, hookId?, entryId? }` → `{ opened }`: opens pricing or billing outside the app and refreshes on return. The shell may refuse untrusted URLs (`POLICY_DENIED`). |
| event `summaryChanged` | the new summary                                                                                                                                                        |

`openCheckout.url` leaves the app, so the shell must check it against an allowlist of billing
origins and answer `POLICY_DENIED` otherwise. The fake shell (§5) accepts in-app paths and
`https:` URLs only.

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

Products translate their own namespace (`od.app.i18n.namespace`) with their own catalog, seeded
from `ctx.locale`; React products connect it with `createI18n` from
`@open-design/shell-sdk/react`. The namespace model and the platform's `common` namespace are
in §8.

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
  the stored data changes incompatibly; the new version starts with no data. Migrating data
  from an older version is not defined in v1.
- `storageKey(product, key, schemaVersion)` is the only place the format is defined:
  `storageKey("motion", "drafts", 2)` → `od.motion.v2.drafts`.
- The format, `od.` prefix included, is decided. Like the product id it cannot change once users
  have saved data; changing it would take a one-time migration of existing keys.

Products sharing an origin never touch localStorage, sessionStorage or cookies directly.

### `projects@1` — the open project

| Method / event        | Params → data                                  |
| --------------------- | ---------------------------------------------- |
| `getActive`           | → `{ project: { id, title?, href? } \| null }` |
| `setActive`           | `{ project \| null }` → `null`                 |
| event `activeChanged` | `{ project }`                                  |

Lets the frame show the open project without importing product code. Project data stays in
the product's service.

### `chrome@1` — frame and navigation

| Method / event         | Params → data                                                                                            |
| ---------------------- | -------------------------------------------------------------------------------------------------------- |
| `navigate`             | `{ to, replace? }` → `null`. `to` is an absolute in-app path: another product or a shell page.           |
| `back`                 | `{ fallback? }` → `null`                                                                                 |
| `openSettings`         | `{ section?, provider?, source? }` → `null` (`account`, `subscription`, `models`, `providers`, `mcp`, …) |
| `requestSignIn`        | `{ mode?: "account" \| "guest", returnTo?, intent?, hookId?, entryId? }` → `{ started }`                 |
| `setTitle`             | `{ title \| null }` → `null`. The only way to change `document.title`.                                   |
| `setLeaveGuard`        | `{ guard: { message } \| null }` → `null`                                                                |
| event `leaveRequested` | `{ reason: "navigate" \| "unmount" \| "close" }`                                                         |

In-app paths: every path a product hands the shell to go to later (`navigate.to`,
`back.fallback`, and `returnTo` in `requestSignIn`, `savePendingIntent`, `reportAuthFailure`
and `openUpgrade`) must pass `isInAppPath()`: a single leading `/`, no backslash, whitespace or
control character, and no empty or dot segments, so it cannot resolve to `//other.host`. Shells
answer anything else with `INVALID_PARAMS`.

Leave guard: set a guard while there is unsaved work. Before leaving the product the shell
emits `leaveRequested`; the product flushes its saves and clears the guard. If the guard is
still set after `LEAVE_GUARD_TIMEOUT_MS` (10 s), the shell asks the user, showing `message`.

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

`status` is `ready`, `empty`, `auth-required` or `unavailable`. Shells may leave this
capability out; list it under `optionalCapabilities`.

### Using capabilities from product code

```ts
import { connectShell } from "@open-design/shell-sdk";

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
   (`*`, `::before`, bare element selectors such as `h1` or `button`), no inline styles or
   classes on `<html>` or `<body>`. Scope every rule to the product root
   (`[data-od-product="motion"] …`, `@scope ([data-od-product="motion"])`, or class names
   from a Tailwind `prefix(…)` build without preflight). Design tokens come from the shell as
   CSS variables.
2. **`document.title`.** Use `chrome@1` `setTitle`.
3. **`<html lang>` (and `dir`).** The shell owns the language; read `ctx.locale` and
   `i18n@1`. Do not let an i18n provider write `lang`, the title or `<meta>` tags.

The contract tests detect all three (section 5). Stylesheets the shell owns carry
`data-od-host`; every other stylesheet in the document is attributed to the product.

## 5. Contract tests

Products run the platform's contract tests in their own CI. They need only the published
package and a DOM (happy-dom, jsdom or a browser):

```sh
pnpm add -D @open-design/contracts@alpha vitest happy-dom
```

`test/contract.test.js`:

```js
// @vitest-environment happy-dom
import { assertContract, checkProduct } from "@open-design/contracts/testing";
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

| Check                            | Fails when                                                                                                                      |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `environment`                    | there is no DOM                                                                                                                 |
| `manifest.valid`                 | the manifest breaks a rule in 1.1                                                                                               |
| `manifest.negotiation`           | the fake shell would not load the product (e.g. a required capability it does not offer)                                        |
| `mount.handle`                   | `mount` throws, times out, or returns no `unmount()`                                                                            |
| `mount.renders`                  | nothing was rendered into the mount element                                                                                     |
| `mount.exercise`                 | the `exercise` step throws                                                                                                      |
| `unmount.empties-root`           | nodes remain in the mount element after `unmount()`                                                                             |
| `unmount.no-leftover-nodes`      | nodes the product added to `<body>` remain (nodes left in `<head>` are a warning)                                               |
| `unmount.releases-subscriptions` | bridge subscriptions are still active after `unmount()`                                                                         |
| `globals.styles`                 | `<html>`/`<body>` inline styles or classes changed, their computed styles changed, or a product stylesheet has global selectors |
| `globals.title`                  | `document.title` changed, even if restored later                                                                                |
| `globals.lang`                   | `<html lang>` or `dir` changed, even if restored later                                                                          |
| `capabilities.declared`          | the product invoked or subscribed to a capability its manifest does not declare                                                 |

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
  tracking) in `state`. `checkProduct()` binds it from the manifest like a real shell
  (`productBinding()`): product id, storage schema version and analytics product.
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
`@open-design/contracts`, installs the tarball into a copy of
`packages/contracts/smoke/external-product` in a temporary directory outside the workspace,
and runs that project's tests. Set `OD_KEEP_SMOKE=1` to keep the directory.

## 6. Versioning

- **Envelope:** manifest skeleton fields, the mount signature, the four bridge methods and
  `MountContext` fields are additive-only.
- **Capabilities:** methods and events are added within a major, never changed or removed. A
  redesign ships as a new major (`session@2`) next to the old one; products move at their own
  pace and a shell offers both while anyone needs the old one.
- **`specVersion`:** bumps only when the envelope itself must change incompatibly. A shell
  accepts every `specVersion` up to its own.
- **Packages:** pre-release (`0.x-alpha`) during the pilot, published under the `alpha`
  dist-tag.
- **API guard:** `packages/*/api/*.api.d.ts` hold the built declarations of every published
  entry point (`@open-design/contracts`, `@open-design/contracts/testing`,
  `@open-design/shell-sdk`, `@open-design/shell-sdk/react`), formatted, one file per entry and split by source module where an
  entry would pass the 800-line budget. `scripts/check-api.mjs` runs in `pnpm check` and CI:
  1. The build must match the committed snapshots, so every API change shows up in review.
     After an intended addition run `pnpm api:update` and commit the snapshots.
  2. The build is compared with the snapshots on the base commit: in CI the pull request's base
     (or the previous `main` on a push), locally the merge base with `origin/main`. A removed
     export, a changed declaration, a removed member or a new required member fails; new
     exports, new optional members (`name?:`, at any depth) and new optional trailing
     parameters pass. `pnpm api:update` refuses to write snapshots that fail this check, so
     breaking changes are blocked by CI, not by review; `api:update` is only for additions.

  Consequences: a method, event or field added to an existing capability within its major is
  declared optional (`name?:`), since older shells and products do not have it. Widening a
  union (a new error code, a new runtime mode) is reported as a change as well; whether and how
  to allow it is open (§10).

## 7. Not in v1

- **Super Agent entry points** (composer options, tools, artifact cards, panel), **Agent
  tools and the MCP contract**: added later as new entry points, i.e. new optional manifest
  fields, each with its own version. Shells that do not know them ignore them.
- **Theme** (light/dark) and **diagnostics**: no capability yet.
- **UI components** (entitlement gates, model avatars, settings primitives): UI cannot cross a
  JSON bridge; they belong in a shared UI package.
- **Prompts and dialogs** (toasts, confirmations): UI as well, so they go into the design
  system or the shared UI package. A capability is added later only if the shell has to own
  them, for example to queue dialogs across products.

## 8. Migrating from the shell modules

The S2 survey of what Motion imports from the shell classed eight symbols as mechanical
replacements, 166 import sites in Motion's code. The platform replaces them with
`@open-design/shell-sdk/react`, a subpath of the SDK package (decided):

- React is a peer dependency (`react` `^19`, optional for products that do not import this
  entry); the build keeps React out of the package and fails if it would bundle it.
- The adapters keep the old signatures, so each import site changes its path and nothing else.
- Every adapter reaches the shell through `MountContext.bridge` and the core SDK. None imports
  shell code, and none writes `<html lang>`, `document.title`, `<meta>` tags or storage (§4).
- The package names no product. Where an old symbol carries a product name (`trackMotion`), the
  entry exports a factory, and the product binds it under the old name with one line.

The product writes one module that makes those bindings, and points its imports at it:

```ts
// The product's shell module (Motion: written in B3).
import { createI18n, createTracker } from "@open-design/shell-sdk/react";
import * as messages from "./i18n/messages"; // the product's own catalog, unchanged
import type { EventFields } from "../../tracking/core";
import type { StudioEvent, studioEvents } from "../../tracking/events";

export const { I18nProvider, useI18n, languages, sourceMessage } = createI18n(messages);
export { useRouteDocumentTitle } from "@open-design/shell-sdk/react";
export const tracker =
  createTracker<{ [E in StudioEvent]: EventFields<(typeof studioEvents)[E]> }>();
export const { track: trackMotion, send, flush: flushMotionTracking } = tracker;
```

and connects them in its mount entry:

```ts
import { ShellProvider } from "@open-design/shell-sdk/react";

export function mount(el: HTMLElement, ctx: MountContext): MountHandle {
  const disconnect = tracker.connect(ctx);
  const root = createRoot(el);
  root.render(createElement(ShellProvider, { context: ctx }, createElement(App)));
  return {
    unmount() {
      root.unmount();
      disconnect();
    },
  };
}
```

| Symbol (shell module)                        | Sites | Replacement                                         | Same signature                                                          | Product-side line                                                                          |
| -------------------------------------------- | ----- | --------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `useI18n` (`i18n/I18n.tsx`)                  | 141   | `createI18n(catalog).useI18n`                       | Yes                                                                     | `export const { I18nProvider, useI18n, languages, sourceMessage } = createI18n(messages);` |
| `I18nProvider` (`i18n/I18n.tsx`)             | 1     | `createI18n(catalog).I18nProvider`                  | Yes                                                                     | (same line)                                                                                |
| `languages` (`i18n/I18n.tsx`)                | 1     | `createI18n(catalog).languages`: the catalog's list | Yes                                                                     | (same line)                                                                                |
| `sourceMessage` (`i18n/messages.ts`)         | 2     | `createI18n(catalog).sourceMessage`: the catalog's  | Yes                                                                     | (same line)                                                                                |
| `useRouteDocumentTitle` (`i18n/I18n.tsx`)    | 1     | `useRouteDocumentTitle`, over `chrome@1` `setTitle` | Yes                                                                     | `export { useRouteDocumentTitle } from "@open-design/shell-sdk/react";`                    |
| `trackMotion` (`motion/tracking.ts`)         | 11    | `createTracker<Events>().track`, over `tracking@1`  | At every call site: the same parameters per event and the same receipts | `export const { track: trackMotion, send, flush: flushMotionTracking } = tracker;`         |
| `send` (`motion/reporting.ts`)               | 8     | `tracker.send`                                      | At every call site, as `trackMotion`                                    | (same line)                                                                                |
| `flushMotionTracking` (`motion/tracking.ts`) | 1     | `tracker.flush`, over `tracking@1` `flush`          | Yes, receipts included                                                  | (same line)                                                                                |

"Yes" is checked by a type test (`packages/shell-sdk/src/react/signatures.test.ts`) against the
original declarations, transcribed from the Motion snapshot S2 surveyed. Every adapter also has
behaviour tests rendered in happy-dom.

What changes behind the same signatures:

- **`I18nProvider`, `useI18n`.** The locale comes from the shell: `ctx.locale` when mounted,
  then `i18n@1` `localeChanged`. A shell locale the product lacks maps to the product locale with
  the same language (`zh` → `zh-CN`), else to the catalog's first locale. `setLocale` asks the
  shell (`i18n@1` `setLocale`) and the view switches when the shell agrees; a locale the shell
  refuses leaves it as it is. The provider no longer reads or writes `localStorage`, `<html
  lang>`, the title or `<meta>` tags, and no longer syncs the desktop shell: the shell does all
  of that. `initialLocale` applies only without a `ShellProvider` (tests, standalone use).
  Messages still load per locale through the catalog's `ensureLocaleLoaded`, keeping the
  current locale on screen until they arrive.
- **`languages`, `sourceMessage`.** The product's own, passed through: the catalog decides which
  locales the product has, and maps translated text back to source messages. The two
  `sourceMessage` sites may as well keep importing the product's messages module directly.
- **`useRouteDocumentTitle`.** The same stack: the latest title shows and the one below returns
  when its view unmounts. It sets the title through `chrome@1` `setTitle`; with no title left it
  sends `null` and the shell shows its default title, where the old hook used the product's
  page metadata.
- **`trackMotion`, `send`, `flushMotionTracking`.** Events go to `tracking@1`; the shell adds the
  product id, device id and identity, and applies consent and Do Not Track. Checking properties
  against the product's event registry stays in the product if it wants it. Receipts map from
  the shell's answer: accepted → `queued`, `accepted: false` → `disabled`, `INVALID_PARAMS` →
  `invalid`, `CONFLICT` → `duplicate`, `BUSY` or `QUOTA_EXCEEDED` → `full`, anything else or no
  connected shell → `config_unavailable`; for `flush`, success → `accepted`, `BUSY` or `TIMEOUT`
  → `retry`, `UNSUPPORTED` or no shell → `disabled`, other errors → `drop` (`empty` is never
  returned). Before `tracker.connect(ctx)` and after its disconnect, nothing is sent.
- **Generic wrappers around `trackMotion`.** A wrapper generic in the event, such as
  `report<E extends …>(event: E, properties: EventFields<(typeof studioEvents)[E]>)`, cannot pass
  its `properties` to the adapter: TypeScript does not relate `EventFields<…[E]>` to the
  adapter's `Events[E]` for an unresolved `E`. Such a wrapper types its parameter as
  `Events[E]` (one type annotation). None of the 166 sites is such a wrapper; Motion's
  `webmcp/tracking.ts` `report` is one.

### i18n namespaces

- The shell owns the language: it chooses it, passes it as `ctx.locale`, announces changes
  with `localeChanged`, and is the only one to write `<html lang>`.
- Each product owns one message namespace, named in `od.app.i18n.namespace` (its `name`). Its
  messages ship in the product package and load per locale on demand; the product translates
  with its own catalog and runtime, which `createI18n` connects to the shell's language. The
  shell reads the namespace to keep namespaces unique across products, to translate
  `od.app.nav` labels and for tooling such as message extraction; in v1 it does not load
  product messages for the product.
- The platform owns two namespaces: `common`, strings every product uses (actions, units,
  errors), and `shell`, the frame's own strings, which products do not use.
- `i18n@1` offers no way to read `common` yet, and how the shell gets a product's messages for
  its navigation labels is not defined either (§10). Until then a product keeps the few common
  strings it needs in its own namespace.

## 9. Motion's URL migration

With one mount point per product (§1.2), every Motion page moves under `/motion`. The table
lists Motion's current URLs from the S2 route survey (`studio/src/router/createAppRouter.tsx`,
line numbers in brackets) and where each one goes. It is the input for B3, which moves Motion's
router under the `/motion` basename.

- **Redirects are the shell's job.** The shell answers every old URL with a redirect to the new
  one, keeping the query string and hash, so bookmarks, shared links and links in sent emails
  keep working. The redirect table and its tests are built in B2; Motion does not keep the old
  paths.
- **Owners are decided for the pilot.** Every page in the first table is Motion's: Explore,
  Assets, Models (model hub and model overview), Design, the Agent placeholder, Templates,
  Skills, Scenarios and Brand kit included. The MCP setup page is Motion's during the pilot; its
  final owner is decided together with C6. Settings and the 404 page are the shell's; `/game`
  and `/studios/game` are Game's.
- **`/` is the shell's.** While Motion is the only enabled product, the shell redirects `/` to
  `/motion/explore`, as `/` leads to `/explore` today. B2 implements it.
- **Platform pages are added, not moved.** A page shared across products later becomes a new
  shell route; Motion's paths in this table do not change.
- Parameters keep their names; `*` keeps the rest of the path.

| Route id       | Current URL (createAppRouter line)                                                                                                                   | New URL                                                                                                                                                            | Owner                                                |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| motion         | `/motion` (51)                                                                                                                                       | `/motion` (Motion's home; unchanged)                                                                                                                               | Motion                                               |
| editor         | `/editor` (85), `/editor/:projectId` (86)                                                                                                            | `/motion/editor`, `/motion/editor/:projectId`                                                                                                                      | Motion                                               |
| studio         | `/create/:scene` (50), `/cinema/:scene` (53), `/sound` (57), `/sound/:tab` (58), `/audio` (59), `/audio/:tab` (60), `/studios/:studioId/:scene` (63) | `/motion/create/:scene`, `/motion/cinema/:scene`, `/motion/sound`, `/motion/sound/:tab`, `/motion/audio`, `/motion/audio/:tab`, `/motion/studios/:studioId/:scene` | Motion                                               |
| cinema         | `/cinema` (52)                                                                                                                                       | `/motion/cinema`                                                                                                                                                   | Motion                                               |
| scenarios      | `/scenarios` (64)                                                                                                                                    | `/motion/scenarios`                                                                                                                                                | Motion                                               |
| scenario       | `/scenarios/:id` (65)                                                                                                                                | `/motion/scenarios/:id`                                                                                                                                            | Motion                                               |
| skills         | `/studios/:studioId` (62), `/skills` (69), `/skills/:id` (70)                                                                                        | `/motion/studios/:studioId`, `/motion/skills`, `/motion/skills/:id`                                                                                                | Motion                                               |
| brand-kit      | `/brand-kit` (78), `/brand-kit/:id` (79)                                                                                                             | `/motion/brand-kit`, `/motion/brand-kit/:id`                                                                                                                       | Motion                                               |
| templates      | `/templates` (84), an overlay                                                                                                                        | `/motion/templates`                                                                                                                                                | Motion                                               |
| explore        | `/explore` (48), `/explore/:community` (49)                                                                                                          | `/motion/explore`, `/motion/explore/:community`                                                                                                                    | Motion                                               |
| assets         | `/assets` (76), `/assets/:id` (77)                                                                                                                   | `/motion/assets`, `/motion/assets/:id`                                                                                                                             | Motion                                               |
| model-hub      | `/model-hub` (71), `/model-hub/:id` (72), `/models/hub/:id` (73)                                                                                     | `/motion/model-hub`, `/motion/model-hub/:id`, `/motion/models/hub/:id`                                                                                             | Motion                                               |
| model-overview | `/models/:id` (74), `/models/*` (75)                                                                                                                 | `/motion/models/:id`, `/motion/models/*`                                                                                                                           | Motion                                               |
| design         | `/design` (54), `/design/projects/:projectId` (55), `/design/:scene` (56)                                                                            | `/motion/design`, `/motion/design/projects/:projectId`, `/motion/design/:scene`                                                                                    | Motion                                               |
| agent          | `/agent` (67), `/super-agent` (68), a placeholder                                                                                                    | `/motion/agent`, `/motion/super-agent`                                                                                                                             | Motion                                               |
| mcp            | `/mcp-setup` (82), `/mcp-setup/:client` (83)                                                                                                         | `/motion/mcp-setup`, `/motion/mcp-setup/:client`                                                                                                                   | Motion during the pilot; final owner decided with C6 |

URLs that are not Motion's:

| Current URL                                 | New URL                                                                             | Owner |
| ------------------------------------------- | ----------------------------------------------------------------------------------- | ----- |
| `/settings` (80), `/settings/:section` (81) | unchanged                                                                           | shell |
| `/404` (87), `*` (88)                       | unchanged                                                                           | shell |
| `/` (47, redirects to `/explore` today)     | `/`, redirecting to `/motion/explore` while Motion is the only enabled product (B2) | shell |
| `/game` (66), `/studios/game` (61)          | `/game`                                                                             | Game  |

Order matters in the redirect table: `/studios/game` goes to `/game` and must be matched before
Motion's `/studios/:studioId`. After the move the two products no longer share `/studios`.

## 10. Open questions

Decided in this version: the product id is the manifest `name` (§1.4), each product has one
mount point under `/<name>` (§1.2), runtime modes say where the app is presented and backend
differences are `features` (§1.2), Motion keeps all of its pages during the pilot (§9), storage
keys are `od.<name>.v<schemaVersion>.<key>` (§2, `storage@1`), and the platform provides
`@open-design/shell-sdk/react` (§8). Still open:

1. **Differences from the desktop host contract** (§1.3): `info()` returns `HostInfo` instead of
   `HostRuntimeInfo`, and the `capability` argument is a capability id (`session@1`) instead of a
   bare name. Both are deliberate; keeping them needs the owner's agreement.
2. **What the API guard lets through** (§6): widening a union (a new error code, a new runtime
   mode) is reported as a change, and methods added within a capability major must be optional
   members. Whether to allow either explicitly is open.
3. **The `common` namespace and product messages in the shell.** Products may get `common`
   through a new optional `i18n@1` method (for example `getMessages({ namespace, locale })`), a
   published package they bundle, or the React entry. The same choice decides how the shell
   translates `od.app.nav` labels without loading the product.
4. **Separate namespace fields.** `od.app.i18n.namespace` and `od.tools.namespace` are still
   their own fields, set to `name` by convention. They could be dropped and derived from `name`.
5. **Motion's analytics series.** Whether Motion needs `od.tracking.product` to continue an
   existing series depends on the id its current events carry; B3 checks.

Not verified yet: a product that brings its own router and React root through `mount()` has not
been run under module federation (S3 verified remote components under the host's router). B4
or B7 should run it once.
