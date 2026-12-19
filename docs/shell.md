# The shell

`apps/shell` hosts the openX products: it reads the environment's registry, gives every enabled
product one route at `productBasePath(name)`, mounts the product's own app there through the contract
([contract](contract.md)) and takes it down again. The frame owns platform navigation,
settings and error pages.

| Path (`apps/shell/`)  | What it does                                                                             |
| --------------------- | ---------------------------------------------------------------------------------------- |
| `src/main.tsx`        | Startup: history coordinator, registry, shell, router.                                   |
| `src/registry.ts`     | `loadRegistry()`: `/__od/registry` with a timeout, checked field by field.               |
| `src/shell.ts`        | Assembles the shell from the registry: products, providers, redirects, `home`.           |
| `src/products/`       | Product sources and loaders, the catalog, module loading, mount sessions.                |
| `src/bridge/`         | One bridge per mounted product; `chrome@1` and the B2a placeholder providers.            |
| `src/routing/`        | The history coordinator, shell navigation, leave guards, redirects.                      |
| `src/ui/`             | The routes, the frame, the product route and its notices.                                |
| `src/styles/`         | The shell's CSS, all in the `od` layer.                                                  |
| `src/chunk-reload.ts` | The one place that reloads the page (`vite:preloadError`).                               |
| `vite/`               | Build-time composition (`virtual:od-products`), `data-od-host`, Tailwind fallback strip. |

## Gateway response headers

When the gateway serves the built shell through `OD_SHELL_DIR`, it can add two optional
headers to `index.html` responses, including page URLs that fall back to that file.

- `OD_PRECONNECT_ORIGINS` takes a comma-separated list of HTTPS origins, such as
  `https://assets.example.com,https://preview.example.com`. The gateway emits a `Link`
  preconnect value with `crossorigin` per origin. The list defaults to empty and invalid
  entries stop the gateway at startup.
- `OD_ORIGIN_AGENT_CLUSTER=1` sends `Origin-Agent-Cluster: ?1` to request an origin-keyed
  agent cluster. The setting defaults to off.

See the [gateway configuration](../apps/gateway/README.md) for the accepted origin format.

The same responses carry five document security headers. Each has a default and a variable
that replaces its value. The gateway checks that the entire value is printable ASCII on one
line before trimming spaces and stops at startup if the check fails. An empty value or one
containing only spaces leaves the header out.

| Header                                | Variable                        | Default                                                         |
| ------------------------------------- | ------------------------------- | --------------------------------------------------------------- |
| `Content-Security-Policy-Report-Only` | `OD_CSP_REPORT_ONLY`            | The policy below.                                               |
| `Permissions-Policy`                  | `OD_PERMISSIONS_POLICY`         | `identity-credentials-get=(self "https://accounts.google.com")` |
| `Cross-Origin-Opener-Policy`          | `OD_CROSS_ORIGIN_OPENER_POLICY` | `same-origin-allow-popups`                                      |
| `Referrer-Policy`                     | `OD_REFERRER_POLICY`            | `strict-origin-when-cross-origin`                               |
| `X-Content-Type-Options`              | `OD_CONTENT_TYPE_OPTIONS`       | `nosniff`                                                       |

The default policy is report-only, so the browser logs a violation and blocks nothing:

```text
default-src 'self';
script-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/client;
style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style;
frame-src 'self' blob: https://accounts.google.com/gsi/ https://preview.open-design.ai https://play.open-design.app;
connect-src 'self' https://accounts.google.com/gsi/ http://127.0.0.1:* http://localhost:* https: wss: https://preview.open-design.ai;
img-src 'self' data: blob: https:;
media-src 'self' data: blob: https:;
font-src 'self' data: https:;
worker-src 'self' blob:;
base-uri 'self';
form-action 'self'
```

The defaults allow Google sign-in (One Tap and FedCM, which need the permissions policy and an
opener policy that keeps popups) and the production preview and play origins. An environment
whose previews or embedded frames live on other origins sets `OD_CSP_REPORT_ONLY` to its own
policy.

### Strict report-only trial

Set `OD_SHELL_CSP_REPORT_ONLY=1` on a test gateway to replace the legacy report-only
value (including any `OD_CSP_REPORT_ONLY` override) with the
[trial policy](../apps/gateway/src/shell-csp.ts). Unset it or use `0` to restore the
legacy behavior. All environments default to off. The trial leaves `OD_CSP` and
existing import map hashes in enforced policies intact.

Each shell document receives a fresh nonce on the before-paint theme script, critical
host style, generated import map and validated startup stylesheet when present.
The default trial rejects inline style attributes in reports, allows same-origin connections
and workers, and reports frames by default. On fixed Test, the OIDC Game document allows
images, media and fonts from `https://releases.open-design.ai`, inline data images and
the fixed gameplay frame. Use browser violation events to check integrations
such as One Tap, playback and isolated previews before approving any additional sources.
The policy has no reporting endpoint and sends no violation data off the page.

### Shared-site Motion reports

On mounted Motion pages at the shared Test or production origin, the trial also
allows catalog media and sandboxed guide resources under `https://r.open-design.ai/files/`,
data images, same-origin and blob frames, and only the site's own sign-in service.
Connections include the Tracert events endpoint and the OpenMotion GitHub
repository endpoint used for the star count. Storage and preview settings
still apply independently.

External guide scripts are limited to two exact content-addressed paths in
`registry/motion-csp.json`. Never grant script access to the entire files directory.
The first inline hash covers the catalog HTML's `data-motion-escape-bridge`.
Verify the source document, both external scripts and that inline hash locally
from the repository root with Node. This reads public files without executing them.

```js
import { createHash } from "node:crypto";
import policy from "./registry/motion-csp.json" with { type: "json" };
import assert from "node:assert/strict";

async function read(file) {
  const response = await fetch(policy.guideFiles + file, { redirect: "error" });
  assert(response.ok);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(createHash("sha256").update(bytes).digest("hex"), file);
  return bytes.toString();
}
const html = await read("4ca1de84c4347f5a12d58fc351105d9285431a260709b2b30a988d619523ea57");
for (const file of policy.guideScriptFiles) {
  assert(html.includes(`<script src="${policy.guideFiles}${file}"`));
  await read(file);
}
const bridge = html.split("<script data-motion-escape-bridge>")[1].split("</script>")[0];
assert.equal(createHash("sha256").update(bridge).digest("base64"), policy.guideScriptHashes[0]);
```

The guide's blob and srcdoc frames inherit the document policy. They set a
resource base and per-template style attributes. Only style attributes permit
inline values. The guide's fixed inline elements use SHA-256 hashes. When
updating the guide viewer, check the text content of its escape bridge and
both collapsed and expanded appearance scripts, plus the injected stylesheet
from OpenMotion's `templateMotionGuideDocument.ts`. Verify both frames with
browser violation events. Keep unrecognized script text reportable. The
gateway leaves enforced policies and the iframe sandbox unchanged.

### Optional Game model viewer and signed storage

Leave `OD_GAME_MODEL_PREVIEW_ORIGIN` unset until the isolated 3D viewer is available.
It accepts one canonical HTTPS DNS origin without a path or wildcard. On the fixed Test
OIDC Game document only, this adds the origin to explicit `frame-src` and `connect-src`
directives in either report-only mode. Custom reports should include both directives.
It leaves enforced policies, other products and the gameplay frame configuration intact.
The gateway does not deploy a viewer or grant access to private objects.

Use `OD_GAME_STORAGE_ORIGIN` for the exact public HTTPS origin used by Game
to sign uploads and downloads. The gateway adds it only to Game's report-only
`connect-src` and `media-src` directives. Leaving it unset adds no source and blocks mounted export redirects. The legacy policy already
allows HTTPS connections generally. Storage CORS belongs to Game, including
PUT for chat and GET with `X-Game-Export-Proof` for the 60-second export ticket.

| Game environment | Gateway setting                                                                                                                                                                                                                  |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fixed Test       | Set `OD_GAME_STORAGE_ORIGIN=https://<S3_BUCKET>.s3.us-east-1.amazonaws.com` for the Test Game instance with regional virtual-hosted S3. Substitute its actual bucket and verify the origin against the signer's public endpoint. |
| OIDC lane        | Set `OD_GAME_STORAGE_ORIGIN=https://s3-<orbit.hostname>` using the Game lane's public S3 endpoint. Substitute the full lane hostname.                                                                                            |

Use the origin alone. Do not include a path, signed query or proof. When an instance
overrides `S3_PUBLIC_ENDPOINT`, use its public origin. Keep the setting absent
until the environment supplies a confirmed endpoint. Neither setting changes
the separate full-site proxy.

## Registry

One JSON file per environment, `registry/products.json` in this repository; the gateway reads
it at startup (`OD_REGISTRY_PATH`) and refuses to start when it is invalid
(`apps/gateway/src/registry.ts`). It also refuses a `PORT` that is set but is not an integer from
1 to 65535 (`apps/gateway/src/env.ts`), with one line on stderr and exit code 1; unset, it listens
on 8787.

```json
{
  "products": [
    { "name": "motion", "serviceUrl": "http://motion:3000", "features": { "diskless": true } }
  ],
  "home": "/motion/explore",
  "defaultLocale": "zh-CN",
  "links": { "mcpSetup": "/motion/mcp-setup", "pricing": "https://open-design.ai/pricing/" },
  "services": { "product": "/motion-api", "auth": "/auth" },
  "telemetry": { "sentry": { "environment": "test", "tracesSampleRate": 0.1 } }
}
```

| Field                   | Rule                                                                                                                                                                                    |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `products[].name`       | A product name (`^[a-z][a-z0-9-]*$`), unique, not reserved (`api`, `healthz`, `__od`, `assets`, `settings`, `shell`, `common`, `auth`, `mcp`, `motion-api`; contract §1.4).             |
| `products[].serviceUrl` | `http:` or `https:`, without query or fragment. A path is kept as a prefix (contract §1.4). A product is enabled exactly when it has one; it never leaves the gateway.                  |
| `products[].features`   | Optional. The product's feature switches here, JSON booleans only (`env.features` is `Record<string, boolean>`). Keys: letters, digits, `.`, `_`, `-`, starting with a letter.          |
| `home`                  | Optional. Where `/` leads: an in-app path. Without it, or when it points into a product that is not enabled, `/` leads to the first enabled product that can load, else the first.      |
| `links`                 | Optional. Named destinations the shell links to, each an in-app path or an `https:` URL. `pricing` is used by the header and One Tap. `mcpSetup` supplies the settings page's MCP link. |
| `services`              | Optional map of named same-origin path prefixes with no query or fragment. Names start with a lowercase letter and can contain letters, digits and hyphens, up to 64 characters.        |
| `telemetry.sentry`      | Optional browser settings. Supports a public DSN, `environment`, `release`, and `tracesSampleRate` from 0 to 1.                                                                         |

`home` and `links` are published, so the gateway also refuses either one when it is a URL that
leads to a product's `serviceUrl`: the same host name, ignoring a trailing dot, and the same
port. The scheme is not compared, so `https://game.internal:3000/levels` leads to the service
`http://game.internal:3000`, and `https://motion.internal` to `http://motion.internal` (both on
their default port). A service address written inside a URL's query is not looked for.

`GET /__od/registry` publishes enabled products, their switches, and the validated shell settings.
The gateway builds the response field by field and keeps each product's upstream address private.

```json
{
  "products": [{ "name": "motion", "features": { "diskless": true } }],
  "home": "/motion/explore",
  "links": { "mcpSetup": "/motion/mcp-setup", "pricing": "https://open-design.ai/pricing/" },
  "services": { "product": "/motion-api", "auth": "/auth" },
  "telemetry": { "sentry": { "environment": "test", "tracesSampleRate": 0.1 } }
}
```

For a product whose browser session and all authentication routes live under its own
API namespace, the private registry may set `isolatedSessionCookiePrefixes`, for example
`{ "alpha": "alpha_" }`. The gateway permits only cookies in that namespace in both
directions for the product and keeps those names out of other products' requests and
responses. The prefixes must start with a letter or digit, end in `_` or `-`, contain
only letters, digits, underscores and hyphens, and be disjoint from one another and
`sharedSessionCookies` and the platform preview cookie. Cookies remain host-only and
under the product's route scope. The product must use its declared namespace for all
session and transaction cookies, including dynamic names and deletions, and set the
same explicit effective Path on creation and deletion (for example, `Path=/` on both).
The gateway sets `Cache-Control: private, no-store` for the isolated product's proxied
responses. The service and edge must also prohibit caching of auth and account responses,
and all isolated auth/API requests must traverse the gateway. The registry option does not
configure login routing, IdP registration, CSRF or an account service; those remain
separate integration requirements.

Each product's switches travel in its own entry (`PublicRegistry.products[].features`); a
product without switches has no `features`.

`home`, `links`, `defaultLocale`, `services` and `telemetry` belong to the shell settings.
`@opendesignai/contracts` types the product entries. The gateway and shell share the validator
for `defaultLocale`, `services` and `telemetry` in `registry/shell-settings.ts`. The gateway
rejects a configured `defaultLocale` without a shell catalog. The shell drops invalid fields
while keeping valid ones.

The gateway includes the same public registry in gateway-served shell documents as inert JSON.
The shell validates it before rendering routes and fetches `/__od/registry` when the document
lacks a usable snapshot. Each fetch attempt has a 5 s
deadline, including the response body. The shell retries once after 500 ms. If both attempts
fail, the home page and unresolved URLs offer a reload. Shell settings remain accessible.
A successfully loaded empty registry shows that no products are enabled. Each field is checked again in the browser
(`parsePublicRegistry()`), with the gateway's rules where the public form has them: an entry
under a reserved name (`RESERVED_PRODUCT_NAMES` from `@opendesignai/contracts`, the list the
gateway uses) is dropped.

- **The shell's own switches: none yet.** The B2a shell reads no switch of its own. When one is
  needed (B2c's settings page showing a section or not), it arrives as a new optional field
  of the registry, not as a product's `features`.
- **`features` hold booleans only.** Addresses and other settings that are not on/off go in
  `links`, never in `features`. Motion's preview domain is such an address: B3 lists Motion's
  runtime `<meta>` values and sorts them into the two; how Motion then reads an address is
  B3's to settle.

## Products

### Where a product's code and manifest come from

The production composition resolves the manifest's optional preload exposures to the emitted
module URLs and writes those URLs and optional loading markup to `.od-startup.json`. The
gateway reads that build artifact for the enabled product selected by the page URL or a legacy
redirect. It inserts the loading markup into `#root` and publishes module preloads in the document
and in its `Link` header. The registry and the build artifact contain public data. The gateway
keeps the artifact itself outside the public static route.

#### Mounted session checks

The gateway retries an upstream `GET /auth/me` once after a 5xx response on the mounted and
whole-site paths. The 100 ms wait and both attempts share the original cancellation signal
and deadline. A 4xx response ends the lookup immediately. The retry covers only identity
lookups. The gateway forwards a business request at most once.

The shared `om:account-change` key also changes when a settings tab hydrates an existing
account. A revision with `signedOut: false` triggers a background check, as do peer login and
workspace notices. Theme and locale writes leave the editor alone. The shell still locks on
explicit logout, pending host switches, HTTP 401 in a signed-in frame and HTTP 403 owner mismatches.

When the gateway confirms `game_signed_out`, the shell can mount Motion with
`guestMode: true` at `/motion` and `/motion/assets`. The shell checks the current browser
address even after Motion pushes or replaces a history entry. Editor links, legacy route
selectors (including `editor`, `template` and `embed`) and authorization returns still
require sign-in. Public GET and HEAD requests to `/motion/_svc/api/motion/runtime-config`
carry no credentials. The gateway returns 502 for any 3xx status or `Location` header there.

The catalog's `/motion/_svc/api/templates/:id/poster` and `/motion/_svc/api/templates/:id/preview`
preserve normal paired-session forwarding for signed-in users. Only `game_signed_out`
permits credential-free GET and HEAD. For those requests the gateway accepts a redirect
only as a 302 to an exact configured HTTPS origin. It strips response cookies and prevents
caching of the redirect. Other 3xx responses and unexpected `Location` headers return 502.
Never log the redirect destination or its query.

The shared Test site uses `motionStorage` from `registry/game-test-overlay.json`.
For production set `OD_MOTION_MEDIA_ORIGINS` to a comma-separated list of the Motion
storage or CDN origins for that environment. Use canonical HTTPS DNS origins without
paths, wildcards or trailing slashes. A missing or invalid list disables guest redirects.
The Test storage origin is never valid in the production list.

Template source, project previews and other private reads still require matching sessions.
A repeated `401 game_signed_out` leaves the guest frame in place.
Signing in replaces it with a frame scoped to the verified account and workspace.

For [opted-in products](contract.md#12-mount-entry), a reported 503 starts the same background
check. If verification is temporarily unavailable, the shell keeps local work mounted and
retries after one second, doubling the delay up to 30 seconds. A verified change of user or
workspace replaces the frame. Sign-out, a mismatch or lost project access closes it. Only a
successful check for the same owner can release the pause. Unmounting clears the subscription.

The composed Motion editor can reuse the shell’s successful `preview/open` check at startup.
Like the Motion service base, this extension is local to the Motion mount. The shell can supply
two optional synchronous functions on the context passed to `mount`:

- `getPreviewScope()` returns `{ generation, accountId, workspaceId }` while the verified login
  remains current. The generation is opaque. The IDs match the user and workspace in `session@1`.
- `takeVerifiedPreview(projectId)` returns those fields plus `projectId`, `verifiedAt` (Unix
  milliseconds) and `body` (the full parsed response). Only one caller can claim it within five
  seconds of verification in the same tab, mount and project.

Either function can return `undefined`. Motion falls back to its usual request on a miss or
a scope mismatch. The result grants no authority for later requests.

For composed Motion under the same-origin mount, the gateway can add low-priority HTML
hints on `/motion/editor/:project` when a Motion session cookie is present. The string setting
`OD_MOTION_EDITOR_PRELOAD` defaults to `core` (mount JS and CSS plus editor core JS).
An unset or empty value uses the default. Set it to `mount` and restart the gateway to hint
only the mount JS and CSS. Other values stop the gateway before it listens. The shell build
records the emitted files in the startup graph. A missing graph or stale file skips the hints.
Cookie presence does not authorize any request or change when the editor runs.

The shell keeps the injected surface visible until the product and its header slots are ready. It
switches to the mounted product with a view transition when supported and follows the user's
reduced-motion preference. The shell serves Albert Sans, used for shared header text and responsive
navigation measurements. The font is distributed under the [SIL Open Font License](../apps/shell/public/fonts/Albert-Sans-OFL.txt).

The shell needs a product's manifest before it loads the product's code: the navigation, the
display name and negotiation use it. A **source** pairs the two:

```ts
interface ProductSource {
  kind: "package" | "remote";
  manifest: unknown; // the product's open-design.json, checked by negotiation
  load(expose: string): Promise<unknown>; // the module od.app.mount.expose names
}
interface ProductLoader {
  sourceFor(entry: RegistryProduct): ProductSource | undefined;
}
```

- **`package` (B4, implemented).** The product is an npm package in the shell's build. The
  composition file (`OD_COMPOSE`, `{ "products": ["<package>", …] }`) lists the packages; the
  Vite plugin `vite/compose.ts` reads each package's `open-design.json` at build time, validates
  it and generates `virtual:od-products`, which inlines the manifests and imports each mount
  module lazily as `<package>/<expose>` (`./App` → `<package>/App`). The shell's code imports
  only that virtual module, never a product path; without a composition file the list is
  empty and the shell builds and starts with no product.
- **`remote` (B7, not implemented).** The registry pipeline negotiates before it moves a
  version pointer, so it has the manifest at hand; it publishes the manifest with the remote's
  entry, and the remote loader loads `od.app.mount.expose` from the remote, the same name. The
  shell then has the manifest before any product code loads, as with packages.

The shell asks its loaders in order and takes the first source; B7 puts the remote loader in
front of the package loader.

### Registry and sources together

`buildCatalog()` merges the registry with the sources:

- Only products the registry enables are shown. A package built into the shell but not
  enabled here stays hidden: no route, no navigation (B5 relies on this).
- An enabled product with no source, an invalid manifest, a manifest for another name or a
  negotiation that refuses still gets its route. The route shows a notice
  (`data-od-notice`: `unavailable`, `refused`, `import`, `invalid-module`, or `mount` when
  `mount()` fails),
  and no other product is affected.
- A valid manifest without `od.app` has no user interface: no route.
- The shell offers every capability of B2a in negotiation (`shellOffer()`); `chrome@1` as
  `available`, the placeholders as `degraded`. A product that requires another capability
  (`models@1`) is refused.

A product's module loads once per page. A failed import is not cached, so a later visit tries
again (a deploy in progress).

### Mounting

Each mount gets its own element (`data-od-product="<name>"`), its own bridge and its own set of
providers (`src/products/mount-session.ts`, `src/bridge/product-bridge.ts`):

- `mount()` may be sync or async. When the route goes away first (fast switching, StrictMode's
  second mount in development), the element is removed at once and the handle is unmounted as
  soon as it arrives, however late; the element is never reused.
- The leave waits for that handle at most `SETTLE_TIMEOUT_MS` (10 s), so a product that is slow
  to start does not hold up leaving it: after that the shell closes the bridge, logs an error
  and completes the leave. A handle that arrives later is still unmounted, once, and recorded
  as `unmounted-late` in the diagnostics. Until then the late product runs on the current URL,
  already outside its base path, and creates its router there (the B2a review saw
  `[beta] router saw /alpha`; contract §1.2).
- A `mount()` that throws or rejects has no `unmount()`: the shell removes what it rendered,
  releases its subscriptions and shows the `mount` notice. Anything else the product created
  (its router, listeners) is the product's to release before it fails (contract §1.2).
- After `unmount()`, the shell counts nodes left in the element and subscriptions left on the
  bridge, warns about them and releases them. The bridge then refuses every call with
  `UNSUPPORTED`. An `unmount()` that does not settle within 10 s is given up on and logged.

The shell offers `storage@1`, `projects@1`, `events@1`, `i18n@1`, `chrome@1` and `tracking@1` as `available`.
`session@1` is `available` when `services.product` is configured and `degraded` otherwise.
The providers in `src/bridge/placeholders.ts` report `degraded`.

| Capability   | Shell behavior                                                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `session@1`  | Shares the account and active workspace, recovers from 401s, and preserves intents across sign-in.                                   |
| `billing@1`  | `getSummary` → `{ available: false }`; upgrade and checkout → `{ opened: false }`.                                                   |
| `tracking@1` | Queues schema-validated events. `flush` sends queued events. Consent, Do Not Track and the deployment policy can disable collection. |
| `i18n@1`     | Owns the active language and announces changes to live products.                                                                     |
| `storage@1`  | Reads and writes versioned per-product Web Storage keys and migrates manifest allowlisted keys on demand.                            |
| `projects@1` | Tracks the open project for the frame and validates its in-app `href` before updating or emitting `activeChanged`.                   |
| `events@1`   | Delivers publications to live product bridges and shell subscribers. A product can publish under its own namespace.                  |
| `chrome@1`   | Handles navigation, leave guards, titles, sign-in and opening settings.                                                              |

The shell stores its own values under `od.shell.v1.*`. During the rollout, writes and removals
also update the legacy copy for manifest allowlisted keys and shell-owned preferences,
including existing session keys.
The stored theme is a JSON object with `theme` and `embeddedTheme` fields. The legacy theme
and product preferences share one object, so the storage layer updates their fields independently.
While dual writes are enabled, mounted Motion and Game share the live `motion.studio.locale`
preference with standalone Motion pages. Both boot and mount prefer a supported Motion value
because only the shell writes both keys and neither key records a timestamp. Mount repairs the
shell copy. Other deployments retain the one-time migration order.
Build the shell with `VITE_OD_STORAGE_DUAL_WRITE=0` at T0 to stop updating legacy copies.
One-time reads from legacy storage continue for values without a current copy or migration marker.

### Desktop host

The shell discovers a top-level OpenMotion native bridge via its asynchronous runtime info
and capability descriptors before mounting a product. Only a compatible desktop host
(contract major 1 and an available window capability, with matching origin if supplied)
sets `ctx.env.mode` to `desktop`. Individual methods and events also require an advertised,
available major-1 descriptor. Missing, incompatible or failed discovery keeps the web path;
missing individual capabilities use their existing web or detached-window behavior.
The native bridge is not a new product SDK capability.

The desktop account capability owns the single interactive browser login flow. A completed
native handoff triggers a forced read of the cloud account summary, rather than supplying
the account from native event data. The shell does not start its silent or One Tap flow when
native login is available. Checkout keeps the existing desktop Pricing URL/attribution rules
and uses the native external browser when offered; native and browser focus notifications
share the billing refresh path. Product telemetry remains in the existing shell queue.
Native process launch/crash metrics are independent; the shell does not forward product
events to native telemetry. An explicit usage-sharing change updates native telemetry as well;
an unset/default-on shell preference never turns native telemetry on at startup.

At startup, a supported native locale wins over shell storage, browser languages and the
registry default. An unset/unsupported native locale is initialized from the shell choice
when writable. Changes synchronize in both directions without echoing a native change.
Other native preferences remain native-owned.

Storage namespaces and legacy-key migration are unchanged: local/session storage is
scoped by the document's origin, and its Electron partition. The desktop OD prototype
uses a distinct per-origin persistent partition, including for a standalone Studio at the
same origin. Neither old storage keys nor cookies are copied across origins or partitions.
The locale preference is synchronized via the native bridge, not via a storage migration.
Native menu actions use the standard leave-guarded router. Settings opens `/settings`,
Help opens `/settings/help`, About opens `/settings/about`, and MCP opens `/settings/mcp`.

### Settings

`chrome@1.openSettings` is a UI control with no business HTTP interface. It opens `/settings`
or a section under it through standard shell navigation, including product leave guards. An
unknown section opens `/settings` and records `unknown-settings-section`. The diagnostic
omits the caller-provided section value.

- `account` uses the session summary. Its token list and mutations are scoped to the active
  workspace by the product service. A newly created token appears once and stays in page memory
  until dismissed or the panel closes. Connected applications are scoped to the signed-in user.
- `subscription` uses the billing provider for summaries and checkout. `models` reads the shared
  model catalog and workspace defaults, with a refresh action.
- `appearance` saves theme and language through shell storage. `privacy` changes tracking's
  browser consent preference. Do Not Track still takes precedence over consent for event delivery.
- `mcp` links to the registry's `links.mcpSetup` destination.

Account management uses the browser session on same-origin product endpoints. The settings
page makes these calls directly through `services.product`.

| Business operation               | HTTP interface                                     |
| -------------------------------- | -------------------------------------------------- |
| List and create workspace tokens | `GET`, `POST <services.product>/tokens`            |
| Revoke a workspace token         | `DELETE <services.product>/tokens/{id}`            |
| List connected applications      | `GET <services.product>/connections`               |
| Disconnect an application        | `DELETE <services.product>/connections/{clientId}` |

### Browser session

| Method, event or shell action                                            | Category   | HTTP interface                                                                                                                                                                                  |
| ------------------------------------------------------------------------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session@1.getAccount`                                                   | Business   | `GET <services.product>/account/summary`. A forced read adds `?refresh=true`.                                                                                                                   |
| `session@1.reportAuthFailure`                                            | UI control | A reported 401 attempts browser session recovery via silent sign-in before asking the user to sign in again.                                                                                    |
| `session@1.savePendingIntent`, `readPendingIntent`, `clearPendingIntent` | UI control | Browser storage. Intents expire after 30 minutes and survive the sign-in redirect in the same tab.                                                                                              |
| `session@1.accountChanged`                                               | UI control | The bridge event carries the new public account summary.                                                                                                                                        |
| `chrome@1.requestSignIn`                                                 | UI control | `GET <services.auth>/login` with an in-app `returnTo`. Silent sign-in uses `prompt=none` and `<services.auth>/silent-complete`.                                                                 |
| One Tap                                                                  | UI control | `POST <services.auth>/one-tap/challenge`, then `POST <services.auth>/one-tap`. For Free and Go accounts with Pricing configured, the destination can use `GET <services.auth>/upgrade-handoff`. |
| Sign out                                                                 | UI control | `POST <services.auth>/logout`. Confirmed logout rotates the tracking device ID and opts this browser out of automatic sign-in until the next sign-in.                                           |
| Switch workspace                                                         | UI control | `POST <services.product>/account/workspaces/switch`, using the browser session.                                                                                                                 |

Mounted Game refreshes the account in place after One Tap for every plan. Only an explicit
checkout request can open the registered Game subscription page.

#### Pending intent ownership

The tab stores its last confirmed owner and its pending intent in session storage, keeping
the confirmed owner available for new edits even while an older intent stays on hold with
its original ownership evidence. The owner is either a guest or an account ID paired with
a logout generation. A missing owner in a tab with a prior-session flag means **unknown**.
Only a successful account summary confirms who can read account-owned contents on the
current page. A reload requires a new confirmation.

Each successful explicit logout publishes a fresh random revision in shared storage. Login
and workspace changes leave that revision alone. Equality is sufficient to distinguish
generations, and independent writers can generate revisions without locking a counter.
Account reads capture the generation before fetching the summary and check it again when
the summary arrives. A pending intent is **on hold** while its owner or generation cannot
be verified. The shell keeps the stored contents and withholds them from products and
draft restoration. A fresh confirmation can release the work within its original lifetime.

| Event                                                                 | Ownership transition and effect on pending work                                                                                                                                                                                                                                                                     |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Confirm signed out                                                    | Remember the guest. Remove confirmed account work and keep guest work in this tab.                                                                                                                                                                                                                                  |
| Save as a guest                                                       | Store the intent with a random draft ID in session storage. On sign-in, the first confirmed account claims the draft before restoring it.                                                                                                                                                                           |
| Confirm signed in or switch workspace                                 | Release work for the same account and generation. Remove work with a different account or an obsolete generation. Binding preserves the original save time.                                                                                                                                                         |
| Authentication expires or the service is unavailable                  | Keep the last confirmed owner for edits. A matching unexpired draft can supply a hint during reauthentication. Its contents await the account summary.                                                                                                                                                              |
| Reload or return from sign-in                                         | Read the tab's previous owner and fetch a new summary. Guest work survives a peer logout and can resume even when a prior-session flag triggers the recovery UI.                                                                                                                                                    |
| Logout succeeds locally                                               | Remove account work and its legacy copy, remember the guest and rotate the shared revision. A failed logout keeps the work and recovery destination.                                                                                                                                                                |
| Logout notice is late, lost or only partly persisted                  | Check the shared generation. A broadcast carries the persisted revision even if writing the notice fails. A late logout for a generation in which the account already confirmed leaves new work intact. Older notices with only timestamps use notification ordering.                                               |
| Shared generation is unreadable or changes during the summary request | Hold the intent. Once storage is readable, a fresh summary in the same generation can release it. A verified intervening logout revokes account work.                                                                                                                                                               |
| Bind a guest draft at tab storage capacity                            | Remove both copies if the account binding cannot be written and deletion still works. Cleanup can delete the legacy copy without allocating a migration marker.                                                                                                                                                     |
| Binding and deletion are both denied                                  | A shared receipt identifies an interrupted binding by draft ID. The next read retries removal of the remaining guest copy. Older guest records lack an ID. After a failed cleanup, hold older guest records with that save time until expiry because their copies cannot be distinguished.                          |
| Shared storage cannot record a binding receipt                        | A verified claim can still commit directly in writable tab storage. If both stores refuse changes, the page withholds the interrupted binding. After reload only durable evidence survives. Explicit storage operations report errors and interactive sign-in can still navigate.                                   |
| Upgrade account work from an older tab                                | Match the account ID and the legacy logout marker against the current generation. Hold a marker that could refer to either side of a logout. A later distinct marker invalidates the old work. A prior-session flag alone leaves ownership unknown. An ownerless draft in a fresh tab can be claimed as guest work. |
| Deadline or cancellation                                              | Expire work 30 minutes after the original save. Cancellation removes ordinary work and disables automatic resume on a draft.                                                                                                                                                                                        |

The logout writer stores a revision with the legacy markers before and after the rotation.
Both markers resolve to that revision for modern records while the compatibility write completes.
An older account record can establish ownership only with a distinguishable current marker.
New logout writers advance the marker even when the clock repeats. A legacy writer that
changes the marker also changes the effective generation.

The shared binding receipt contains only a draft identifier and its deadline. Successful
binding removes the receipt. Later bindings try to clear expired receipts left by closed
tabs and continue if that cleanup fails.
A peer needs a delivered notice or a durable shared change to observe a logout.

#### Session regression cases

| Case                    | Expected outcome                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------------------- |
| N1                      | Concurrent recovery callers share one iframe and one forced account read.                               |
| N2                      | Confirmed logout cancels recovery and removes its iframe.                                               |
| N3                      | Repeated clicks during logout send one request.                                                         |
| N4                      | Failed logout preserves the intent. A successful retry clears it.                                       |
| N5                      | An explicit return path takes precedence and keeps its query and fragment.                              |
| N6                      | The intent's path takes precedence over the saved recovery path.                                        |
| N7                      | Peer logout clears account work and the login flag before the summary returns.                          |
| N8                      | Catch-up after logout and login discards the previous session's intent.                                 |
| N8 (storage assertions) | The tab stays signed in to the same account. Both stored copies are gone and no home draft is restored. |
| N9                      | Logout at tab storage capacity clears the pending action.                                               |
| N9 (storage assertions) | Both copies are physically removed and reads return empty.                                              |
| N10                     | A restricted read returns `INTERNAL_ERROR`.                                                             |
| N11                     | A quota failure during explicit clear returns `QUOTA_EXCEEDED`.                                         |
| R1                      | Interactive sign-in cancels the pending silent retry.                                                   |
| R2                      | An unrelated failure leaves the original recovery in flight.                                            |
| R3                      | A duplicate login revision triggers one refresh.                                                        |
| R4                      | A peer workspace change keeps work for the same account.                                                |
| R5                      | Logout removes a legacy-only pending record with dual writes disabled.                                  |
| R6                      | Guest work created after logout survives the next login.                                                |
| R7                      | Without a return override, use the current path with repeated query fields.                             |
| R8                      | Failed logout preserves the recovery destination for a login retry.                                     |
| R9                      | Work submitted on the signed-out screen survives the redirect to a newly confirmed account.             |
| R10                     | After session expiry and reload, reauthentication can show a draft hint.                                |
| Q1                      | A 503 and a forced read during recovery still share one refresh.                                        |
| Q2                      | Repeated 401s retain the first recovery path.                                                           |
| Q3                      | Guest work survives a missed peer logout and binds on login.                                            |
| Q4                      | Work saved after a newer confirmed login and a late older logout is immediately readable.               |
| Q5                      | Failed logout followed by reload keeps the same account's work and original save time.                  |
| Q6                      | Confirmed logout followed by reload removes the prior intent and its draft hint.                        |
| Q7                      | A Unicode return path preserves encoded query delimiters and the fragment.                              |
| Q8                      | Cancelling and retrying preserves repeated query fields and the fragment.                               |
| Q9                      | A confirmed guest can reload into recovery and submit new work for the returning account.               |
| Q10                     | Binding one millisecond before expiry preserves the exact original cutoff.                              |

The session provider returns `unavailable` when it cannot read a usable summary. Browser tabs
notify each other of login, logout and workspace changes using BroadcastChannel. Each tab
reloads its account from the service. The channel carries a change type, revision, and timestamp.
For line B, non-browser callers use OAuth 2.1 with PKCE or a PAT. The product service validates
the bearer token and the gateway forwards the request.

### Browser telemetry

The shell reads browser tracking settings from `GET <services.product>/tracking`. It forwards
Studio batches to `POST <services.product>/tracking` and sends Tracert events directly to the
collector described by the browser settings. Both destinations use the same event and browser
device IDs. The shell takes the Tracert product from the bridge's manifest binding. For events
the shell emits, it takes that binding from the current route or the home route. Motion resolves
PostHog identity from the same-origin session and supplies the pilot's PostHog product value.
When the configured service is `/motion-api`, only Motion events enter this legacy PostHog
batch; other products can use the product-bound Tracert delivery, which retains their binding.

The closed Studio schema comes from the Motion snapshot under `registry/tracking/`. The browser
configuration's `allowlistEnabled` flag applies the additional cloud event and surface filters.
The shell persists browser consent at `od.shell.v1.tracking-consent` and honors Do Not Track.
It discards pending telemetry when consent is withdrawn. It uses the storage layer to migrate
the existing browser device ID. The session provider can call `tracking.setIdentity` to update
Tracert identity and rotate the device ID on sign-out or account switch.

The shell flushes on `pagehide` and when the document becomes hidden. Operational diagnostics
use `POST <services.product>/diagnostics/events`. Sentry initializes once per page when the
registry supplies `telemetry.sentry.dsn`. Its environment, release and trace sampling rate come
from the same settings.

The shell sends document timing distributions to Sentry Metrics for 1% of browser tab sessions
by default. The document's `Server-Timing` can supply gateway and Cloudflare durations, country,
colo, and cache status. To evaluate origin + connection latency, aggregate the
`od.shell.navigation.cf_origin_connect` distribution, not the individual phase medians.
It records the same document's Cloudflare origin duration plus `connectEnd - connectStart`
(including TLS, zero for a reused connection), only when both timings are valid.
Country counts represent sampled document navigations, not distinct users.
Set `telemetry.navigationSampleRate` to `0` in the registry to pause
document timings. Vite preload error and recovery counters use the same Sentry project, with
the existing tracking preference and Do Not Track applied independently of the timing sample.

### Shell language

The shell starts with the saved `od.shell.v1.locale` preference, migrated on demand from
`motion.studio.locale`. In its absence, the first browser preference that matches a shell
catalog wins. The contracts negotiator checks exact tags, then matching languages with
a matching script first. For example, `zh-HK` resolves to `zh-CN` in the pilot. The shell
then falls back to the registry's `defaultLocale` or to `en` if the setting is absent.
For mounted Motion, the gateway supplies `zh-CN` when the registry omits that setting,
matching standalone Motion on browsers with no supported language.

Each catalog in `apps/shell/src/i18n/locales` contains the same `shell` message keys and
loads in its own chunk. The shell owns `<html lang>` and supplies the current locale when
mounting a product. A successful change updates the shell and publishes `localeChanged`
to the live product bridges.

| Method or event | Category   | Behavior                                                             |
| --------------- | ---------- | -------------------------------------------------------------------- |
| `getLocale`     | UI control | Reads the current document locale.                                   |
| `setLocale`     | UI control | Saves a supported catalog code. Other codes return `INVALID_PARAMS`. |
| `listLocales`   | UI control | Lists supported catalog codes and native labels.                     |
| `localeChanged` | UI control | Announces an actual change to the document locale.                   |

All four use the in-page bridge and browser state.

## Develop a product in the shell

Install the development runtime in a product repository and add its plugin to the
product's Vite 8 config.

```sh
npm install -D @opendesignai/dev-runtime@alpha
```

```ts
import { odDevShell } from "@opendesignai/dev-runtime/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    react(),
    odDevShell({
      entry: "/src/app.tsx",
      home: "/alpha/explore",
      serviceUrl: "http://127.0.0.1:4173",
      services: { product: "/acme-api", auth: "/auth" },
      sharedSessionCookies: { alpha: "alpha_session" },
    }),
  ],
});
```

Start the product's Vite dev server and open its URL. The same origin serves the
prebuilt shell, the gateway and the product's Vite modules. Vite applies the
product's HTML transforms and handles refresh and hot updates. The `entry` points
to the dev module exporting `mount` from the product's Vite root. Set
`manifestPath` to override the default `open-design.json` in that root.

Omit `serviceUrl` to mount the product with no backend. The gateway publishes the
product and its `features` and reports its API as disabled. With a backend, the
gateway forwards the product API and the prefixes configured in `services`.
The shell uses `services.product` for its product-backed capabilities.

Saving the manifest re-runs capability negotiation and reloads open pages.
`/__od/dev/status` returns the current result, the shell and contracts versions
and suggested fixes. Set `strictNegotiation: true` to stop the dev server when
negotiation fails at startup or after a manifest edit.

## Frame

See [Apps sidebar](sidebar.md) for the optional product-specific frame and mount marker.

The product switcher lists the enabled products and their localized titles. Primary links
come from each enabled product's `od.app.nav` and use its localized labels. The breadcrumb
uses the current product and matching navigation entry, and adds the project when the
`projects@1` provider supplies an active project. The Account control is disabled while
`session@1` is degraded. The header shows Pricing when the registry has a `links.pricing`
destination. In-app links follow the shell's leave flow and HTTPS links open in a new tab.
The frame can render [configured campaigns](campaigns.md) above the header, in a launch dialog,
and next to Pricing.

Unknown shell URLs show the 404 page with a link back to the configured home. Route errors
show a recovery link, with the frame still available when the error was in a child route.

## Two routers, one history

The shell's router (react-router 8, data router) owns each product subtree; the mounted product brings
its own router with basename `productBasePath(name)` (`/studios/game` for Game). Both listen to the same `window.history`, and each
learns about a URL change only from its own calls and from `popstate`. Left alone, that
breaks in four ways, each seen in the browser tests with the corresponding part of the shell
switched off:

| Without                                                     | What happened                                                                                                                                                                        |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Holding traversals that leave a product                     | Back from Alpha's editor with unsaved work went straight to Beta: Alpha unmounted without `leaveRequested`, its guard was never asked and the draft was lost.                        |
| `syncRouters()` after the shell's navigation into a product | The shell's links into Alpha's sub-pages changed the URL, but Alpha kept showing its home page: its router did not hear the shell's push.                                            |
| Reading the URL from the coordinator                        | The shell's navigation kept highlighting Alpha's home after Alpha pushed `/alpha/explore`: the shell's router did not hear the product's push.                                       |
| Push instead of replace into the mounted product            | With a `useBlocker` active in Alpha, the shell's replace plus `popstate` reached the blocker as a traversal of 0; react-router undid it with `history.go(-0)` and the page reloaded. |

Two more problems showed up on the way:

- **The product's: a router left listening.** A react-router data router keeps its `popstate`
  listener until `router.dispose()`. Alpha without it left one listener per visit, counted
  through the DevTools protocol (`switch.spec.ts`). The contract now says so (§1.2).
- **The shell's: a product mounted once more on its way out.** After a held traversal was
  replayed, the shell ended the product's leave as soon as the URL changed. React rendered that
  before the shell's router had moved to the new route, so the product's route mounted the
  product again for a moment, and its new router started at the other product's URL. The tests
  only noticed once the test products reported every URL outside their base path that their
  router saw (`[alpha] router saw …`). The leave now ends when the product's route itself is
  gone (`navigation.left()`), and the browser tests fail on any such report.

What the shell does (`src/routing/history.ts`, `src/routing/navigation.ts`):

- **A history coordinator**, installed before either router: it wraps `pushState` and
  `replaceState` and listens to `popstate` in the capture phase, so it sees every change first.
  The shell's frame reads the URL from it, not from its own router.
- **The coordinator holds traversals during shell navigation and the leave flow.** It
  drops further scripted traversals during that interval and restores browser traversals
  to the previous entry. For a traversal out of a product, the shell restores the source
  URL, runs the leave flow, waits for the mount to dispose, then replays the traversal.
  The rollback stays hidden from both routers. Where available, the Navigation API
  targets the saved entry by key so an overlapping traversal cannot change the starting
  point of a relative `go()`. The History API fallback uses the entry delta. Outside the
  shell's navigation, the product's own `useBlocker` handles traversals within its routes.
- **How far a traversal goes** (`delta`) is the difference of the `history.state.idx` values
  that react-router writes into each entry, which is why products must use react-router's
  browser data router (contract §1.2). A traversal to or from an entry without `idx` (another
  router, a plain `pushState`, a `#fragment` link) cannot be placed. It passes as before,
  unchecked: no leave flow, and the product's router may see a URL outside its base path. The
  coordinator reports it (`reportUnchecked()` in `diagnostics.ts`): a `console.warn` in
  development builds and a `traversal-without-index` event (`from`, `to`) in diagnostics builds.
  The shell also submits `traversal_without_index` to the tracking provider. Until Motion adds
  the event to the closed schema, the shell sends the index-presence flags to the diagnostics
  endpoint when configured and consent permits it.
- **Navigation from the shell into the mounted product is a push followed by a marked
  `popstate`** (`syncRouters()`), which the product's router handles as a traversal. A replace
  is turned into a push (see the table).
- **Leaving a product** (the shell's links, `chrome@1` `navigate`) emits `leaveRequested`, waits
  for the guard, then lets the shell's router push; the product's router does not hear that
  push and the product unmounts with its route.
- **A product's route matches its name as written.** `/ALPHA/editor` and `/%61lpha/editor` are
  not alpha's: they show not found, and are not rewritten to `/alpha/editor` (B2 decision). The
  shell decides which product a URL belongs to by the first segment of the raw path, and the
  product's router strips its basename from the raw path too. react-router, by default, matches
  routes without case, and it always decodes each segment before matching. A URL in another
  case mounted the product, but the shell saw no product there and skipped the leave flow, so
  leaving lost unsaved work; with percent-encoded letters the product's router also saw a URL
  outside its base path. Product routes are case-sensitive, and the route renders the product
  only when the raw segment is its name (`ExactProductRoute` in `ui/routes.tsx`), before
  anything of the product loads (`routing.spec.ts`).

`chrome@1` `navigate` with `replace: true` into the product's own pages still adds an
entry so the product's router can block that traversal. The test in `review-race2.spec.ts`
reproduces overlapping shell clicks and traversals and checks the document, mounted
product and the URLs observed by the product routers.

## Leave guards

`chrome@1` `setLeaveGuard` stores a default slot and optional named slots per product.
Before changing products the shell emits `leaveRequested` with `reason: "navigate"` and a
`requestId`. The shell proceeds when the product confirms that request or clears every slot.
After `LEAVE_GUARD_TIMEOUT_MS` (10 s), the shell shows the first remaining guard's message
in an in-page dialog. Staying keeps the product and URL in place. On `beforeunload` the shell
emits `leaveRequested` with `reason: "close"` and prompts through the browser if any guard
remains after event delivery and the product did not confirm synchronously. In desktop mode,
the native host must honor this unload veto for Close, Quit, Reload, environment change and
restart, retaining the current document and session on cancellation; OD does not alter editor
saving or perform native destructive transitions.

## Redirects

`registry/redirects.json` groups old URLs into sections by destination product, built
from the URL table in [Motion's migration](motion-migration.md#2-urls). The shell compiles it
at startup (`src/routing/redirects.ts`):

- Patterns are segments: static, `:param` or a final `*`. A target uses only the parameters
  of its pattern and must lie under its section's product.
- The most specific active rule wins segment by segment (static, then `:param`, then `*`).
  When Game is disabled, `/studios/game/*` takes precedence over `/studios/:studioId`.
  When enabled, Game owns the exact mount and known pages. The old `/game/app`
  and cached `/studios/game/app` links resolve once to the same mount. Retained
  Motion bookmarks take precedence before the product router runs.
- The query string and the hash are kept; `*` keeps the rest of the path.
- Checkout returns with `checkout=success` or `checkout=cancel` use the Motion Explore
  rule after checking for legacy bookmarks. When Game is disabled, root attribution
  (`utm_*`, `od_entry_*`) also uses that rule.
- `query-or-hash` sends other root queries or hashes to Motion while Game is disabled.
  With Game enabled, a single unambiguous `page=game` selects Game. The shell
  consumes that key and uses the old `id` as `game` if no explicit value is set.
  Checkout, settings and other conflicting bookmark intents retain precedence.
  Known Motion bookmark indicators select Motion and ordinary query
  and hash values follow the configured home with the original parameters preserved.
- A section is active when its destination product is enabled and the product named by its
  optional `unlessEnabled` field is disabled and optional `whenEnabled` field is enabled. Existing product routes take precedence, with the
  aliases in active sections' `productBookmarks` also eligible for redirects.
- The matcher drops destinations outside the app. Query strings and hashes pass through
  as-is because they cannot change the destination path.

The tests run every row of the migration table and check that the table in the document and
the file agree (`src/routing/redirects.test.ts`).

## Styles

The layer rules for products are in the contract (§4, cascade layers). The shell's side:

- `index.html` declares `@layer od;` first in `<head>`, before any stylesheet. The shell's
  CSS (`src/styles/shell.css`) is entirely inside `od`, with `od.theme`, `od.tokens`,
  `od.base` (Tailwind preflight), `od.components`, and `od.utilities`.
- The shell's Tailwind utilities use `prefix(od)`, for example `od:flex`. The shell's
  scoped design tokens are defined in `od.tokens`.
- The browser tests check the layer order from `document.styleSheets`, that every shell rule
  is inside `od`, that a product's rules win over `od.base` whatever their specificity, and
  that mounting a product changes none of the frame's computed styles (`styles.spec.ts`).

Tailwind 4 adds `@layer properties { @supports (…) { *, ::before, ::after, ::backdrop { … } } }`
for browsers without `@property`. In a product that `*` rule is a global style; the shell
strips the block from its own CSS too (`vite/tailwind-polyfill.ts`), and the test products do
the same in their build. Products will need the same step; a small Vite plugin from the
platform would spare each product its copy (open).

### Theme and token aliases

The shell targets Vite 8.4.1’s `baseline-widely-available` default for JS and CSS
(Chrome and Edge 111, Firefox 114, Safari and iOS Safari 16.4). For shell styles and
gateway HTML, define theme colors in the base and `[data-theme="dark"]` token rules.
These browsers can accept a custom property containing `light-dark()` and then discard
the color where the property is used, so an earlier declaration alone is insufficient.

The shell applies `data-od-ui` and the computed `data-theme` to `<html>`, then keeps
`color-scheme` and `theme-color` in sync. The web shell defaults to dark. The embedded
theme uses its own saved preference and defaults to the system color scheme. A saved
`system` preference also follows system changes in web. The theme settings come from
`od.shell.v1.theme`, migrated from the legacy Studio UI preferences.

[`motion-token-aliases.css`](../apps/shell/src/styles/motion-token-aliases.css) is the
B3 coverage and codemod mapping. Each declaration inside `:where([data-od-ui])` is
one mapping in the form `--motion-x: var(--od-x);`. The property is the legacy name
and the argument of `var()` is the replacement. The shell imports this table as CSS.

### `data-od-host` (spike)

The contract tests attribute every stylesheet without `data-od-host` to a product, so the
shell's own stylesheets carry it. Vite adds no attributes of its own; `vite/host-styles.ts`
does it:

- **Development.** Vite injects each CSS module as `<style data-vite-dev-id="<file>">` from a JS
  module. For CSS under `apps/shell/src`, the plugin appends one statement to that module that
  sets `data-od-host` on its `<style>`. A hot update runs the module again, and with it that
  statement (hot updates are not covered by the tests).
- **Production.** The shell's CSS ships in the entry, as `<link rel="stylesheet">` in
  `index.html`; the plugin classifies each CSS file by the modules it came from and adds the
  attribute to the shell's. Two cases cannot be attributed and fail the build: shell CSS in a
  lazily loaded chunk (Vite injects that `<link>` at runtime, without a hook for attributes),
  and a CSS file that mixes the shell's and a product's styles.

The frame, route notices and leave dialog use the entry stylesheet. The browser tests
check that only the shell's sheets carry the host marker in dev and preview. Product styles
remain in their own lazily loaded files.

## Reloads

Only the shell reloads the page (contract §4). On `vite:preloadError` it shows a refresh
notice and attempts one automatic reload per tab using `sessionStorage`. Further errors
surface to the caller, even when the first attempt takes a long time. If session storage
is unavailable, the refresh notice remains available. Automatic and manual refreshes
both use the browser's leave prompt when an editor has unsaved changes.

## First load

`pnpm build` emits the shell's Vite manifest. Run `pnpm size:first-load` to check the built
shell, or add `--json` for a machine-readable report. Both `pnpm check` and CI run the check
after the build.

The budget covers the module entry scripts, module preloads and linked stylesheets in
`index.html`, plus the initial `zh-CN` catalog and its static dependencies. The check uses
the catalog's source path in the Vite manifest, counts each file once and sums the sizes
of the individual files compressed at gzip level 9. It reports the remaining JS and CSS
in `assets/` separately. The limits are 2,359,296 B raw (2.25 MiB) and 665,600 B gzip
(650 KiB).

The check applies both limits to each product page after adding that product's gateway preloads.
The summary reports the measured page with the largest compressed first load.

For a packed Motion package with Explore startup metadata, composition resolves the
mount facade and lazy Explore entry against the emitted shell bundle, recording their
static JS/CSS closure. The gateway adds download-only hints for the two entry points
and the static modules and styles unique to the Explore startup closure relative to mount, on confirmed Explore documents, not for other routes. These additional hints use low fetch priority to leave the shell entry and mount on the critical path. The closure
must fit 20 requests, 850,000 gzip bytes, 3,500,000 raw bytes and six static dependency
levels; otherwise composition fails its startup budget and the gateway omits mismatched or oversized metadata. The explicit hints also count
towards the existing document budget above. The graph's shell-entry and mount anchors
bind it to the current composed build; every referenced file must exist in that build
at its emitted size. Its metadata is included in the same release inventory as the
document and immutable assets. An upgrade or rollback serves the new document's
hints while the existing asset archive continues to serve older hashed URLs.

Build custom output with `pnpm --filter @opendesignai/shell build --manifest` and pass its
directory with `--dir`. Use `--locale` to measure a different catalog, and
`--max-raw-bytes` or `--max-gzip-bytes` to override the limits. For example, after building
the shell with the Alpha fixture into `e2e/.output/first-load-alpha`, verify that its app
chunk stays out of the entry scripts and module preloads.

```sh
pnpm size:first-load --dir e2e/.output/first-load-alpha --forbid-entry-pattern 'assets/app-' --json
```

The check fails if a separate catalog chunk for another locale enters the first load or
if an emitted stylesheet contains `--lightningcss-` variables.

| Build             | Catalog | Raw (B) | Gzip (B) |
| ----------------- | ------- | ------: | -------: |
| Shell alone       | `zh-CN` | 564,827 |  170,890 |
| Shell alone       | `ru`    | 577,439 |  172,176 |
| Shell with Alpha  | `zh-CN` | 566,596 |  172,525 |
| Shell with Motion | `zh-CN` | 577,980 |  179,113 |

All four measurements passed both size limits and reported zero stylesheet violations.
The Motion measurement includes the legacy Game bookmark redirects.

Run `pnpm compose:motion --tarball /path/to/opendesignai-motion.tgz` with an npm-packed
Motion package, or use `--motion-dir` with a built `packages/motion` directory or
its OpenMotion checkout. Provide the matching [private package maps](symbols.md)
with the tarball, by `--package-maps` or next to the tarball. The command uses `.compose/` for staging and writes the shell
to `.compose/dist`. It checks the shared dependency paths and keeps editor modules
outside the entry graph. The size report is `.compose/dist/.vite/first-load.json`.
Use `--out-dir` to choose a different output directory. The build clears that directory.

The `compose-motion` CI job builds and packs Motion from the full OpenMotion commit in
`compose/motion-pin.json`. It uploads the first-load report and builds the composed
gateway image. See the [gateway image instructions](../deploy/README.md#gateway-image)
for local builds.

## Browser tests

`e2e/` runs the shell in Chromium against six test products in `fixtures/` (never
published): `alpha` (React, its own router, Tailwind 4 without preflight, `chrome@1` and
`i18n@1` through the shell SDK, a leave guard, a `useBlocker` and a portal inside its mount
element; the reference that follows the contract), `beta` (plain ES modules, React through
`createElement`, no build step; its own router), `gamma` (requires `models@1`, refused),
`delta` (`mount()` fails), `hidden` (built in, but without a service URL in the registry, so
never shown) and `stray`, a counter-example that breaks the contract on purpose: it puts a node
into `document.body`, outside its mount element, which only its `unmount()` removes, so the
tests can check that the shell calls it. Vite dev and Vite preview each use the fixture registry.
The built gateway also serves the production shell from `dist/` with the repository's empty
registry.

```sh
pnpm build                                            # builds the test products too
pnpm --filter @opendesignai/e2e exec playwright install chromium
pnpm e2e                                              # or OD_E2E_CHROME=/path/to/chrome pnpm e2e
```

CI runs them in the `browser-tests` job. Diagnostics for the tests (`window.odShellDiagnostics`:
mount and unmount events with leftover counts, late unmounts, traversals the coordinator could
not place) exist only in builds with `VITE_OD_DIAGNOSTICS=1`.

For a local Motion directory smoke, place the packed tarball next to its
`motion-package-sourcemaps/` directory. From the repository root run

```sh
bash scripts/smoke-motion.sh .compose/motion.tgz
```

Append `--grep 'unmounts Motion cleanly'` to run only the Settings round trip.
The helper builds a temporary shell with diagnostics enabled and the view probe off,
runs against the local mock, and removes the shell on exit. The ordinary
`.compose/dist` build omits the diagnostics required to check unmount counts.

Run the public language and responsive comparison against a deployed Test lane with:

```sh
OD_PUBLIC_PARITY=1 OD_SMOKE_BASE_URL=https://gr-a.powerformer.net \
  pnpm e2e:motion public-parity.spec.ts --reporter=html --trace off
```

The comparison opens fresh guest browser contexts for production and Test. The browser sends
only GET requests and keeps language changes local to the test context. The HTML report includes
screenshots and the measured layout at each viewport. The browser uses HTTP/1.1 for this
comparison so edge transport stalls do not obscure the UI results.
