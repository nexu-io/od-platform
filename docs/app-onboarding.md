# Local product onboarding

This is the pre-T1-02, local-only K1/K3/K4 path. It leaves the current Motion
composition, release pointers, and environment registry untouched. The product
owns its code; the platform owns the reviewed registration data.

## Create and check

After the matching packages are published:

```sh
npm create @opendesignai/app alpha
cd alpha
npm install
npm run dev
npm run check
```

Until publication, use `pnpm build && pnpm app-scaffold:pack` in this repository
to exercise the same commands from external, installed tarballs. The generator
uses the plain-DOM mount pattern of the external-product contract fixture and
the Vite dev shell of the alpha fixture. It does not install or publish anything,
or overwrite an existing directory.

`od-app check --manifest open-design.json --tier L2` expects a built product
(`dist/`, with the manifest's mount exposed by package.json). It reports:

- Manifest and mount/preload/manifest package export validation and declaration coverage of L0 (mount), L1 (session, i18n,
  chrome, tracking), and L2 (billing including entitlements, storage, projects).
  Capabilities can be required or optional. These are onboarding profiles, not
  new capability ids or a change to the negotiated contract.
- Negotiation with the packaged shell the installed contracts version and declared shared-package ranges,
  and the TCK (including mount, unmount and remount) at each smoke route in a fresh worker realm using
  the signed-in fake host. The development shell without a backend can offer
  degraded capabilities; a degraded offer is reported, not a production pass.
- Source and emitted-code import boundaries (emitted imports must be bundled or
  on the host shared-specifier list), strict parsing and root-scoping of
  all emitted CSS. Anchor each selector to the product root directly or through
  `:where()` with every branch anchored. Sibling escapes are rejected. Flatten
  nested selectors before emitting. Follow [contract §4](contract.md) for scoped
  keyframes and non-inheriting custom properties.
- First load counts the mount entry, declared preloads, static imports and
  re-exports, and their CSS once per file at gzip level 9. Standalone stylesheets
  with no import from a reachable module also count. Top-level `import()`
  and `await import()` count toward first load. The checker treats imports
  inside functions as deferred, even when `mount()` calls them immediately.
  Review those calls during registration. The distribution limit still applies.
  The default is 102,400 bytes. Request a higher or lower limit in
  `smoke.firstLoadBudget.gzip` during registration. Local checks preview that
  request and composition reads the reviewed platform copy of `product.json`.
  `--budget <bytes>` can tighten the limit. The separate whole-dist figure uses
  the same gzip sizes, excludes maps and blocks above 2,000,000 bytes.
  Before reading files, the checker limits raw input to 16 MiB per file and
  64 MiB per checked tree. Both `src` and `dist` must resolve inside the package.
  Emitted modules can import local JS, MJS, CJS and CSS files.
- Manifest and **source** contract-index SHA-256, packaged runtime/contract
  versions, per-route TCK checks, artifact byte counts and content hashes. Nonpassing checks exit
  nonzero. This is a local check of trusted product code, not a sandbox for
  untrusted packages.

A mount smoke at a deep path is not proof of that page's business behavior.
The budget is not a measured host+product first-load budget. CSS injected at
runtime is inspected by the existing TCK; the stricter emitted CSS profile
does not replace the future K10 TCK changes. Neither this CLI nor a passing
report authorizes an environment promotion (G2–G8, actual browser/API,
release-index integrity, version matrices, and Kase evidence remain separate).

## Develop Design with one Vite server

Follow the [Design launcher setup](https://github.com/nexu-io/open-design/blob/749e40570e095004ce59ad2bcaeb4c909b2679e9/docs/cloud-branch.md#在本地壳中加载)
for the matching `open-design` checkout, mounted cloud-api listener and
disposable database. Until the matching dev-runtime is published, install
dependencies in both checkouts and run `pnpm build` in `od-platform`. If the
launcher is missing its dist entry, run `pnpm --filter @open-design/tools-dev build`
in `open-design`. From the Design root, run

```sh
pnpm tools-dev run platform --platform-root ../od-platform
```

Open the printed loopback URL ending in `/design` in a fresh browser context.
The same Vite server serves the built shell, transforms the product entry and
workbench frame, and runs the dev gateway. Product components support hot
updates. Rebuild the platform after shell changes and reload the top-level
page when the frame handshake needs to run again.

Check `/__od/dev/status` for a successful negotiation, then verify the account
summary, mounted session and project list. The [signed local setup](design-assertion.md#local-composition)
uses disposable identities and keys. Fixture mode checks only shell and frame
delivery. Products such as Game can continue to omit the service and
`localDesign` for a frontend-only session with degraded capabilities.

## Register (draft only)

When the product has a real build, add a sibling **product.json** (K1 draft;
the shape has not yet been finalized by T1-02). Example fields:

```jsonc
{
  "name": "alpha",
  "appId": "alpha-cloud",
  "repo": "example/alpha",
  "owner": ["alpha-team"],
  "aliases": {
    "sourceProduct": "alpha",
    "clientSource": "alpha-cloud",
    "hostFamily": "alpha-cloud",
    "od_origin": "alpha-cloud",
  },
  "tier": "L2",
  "pin": {
    "repo": "example/alpha",
    "commit": "<full producer commit>",
    "package": "alpha",
    "version": "0.1.0",
    "integrity": "<npm sha512 integrity of the actual tarball>",
  },
  "delivery": "bundled",
  "env": {
    "local": { "serviceUrl": "http://host.docker.internal:4174", "features": {} },
  },
  "session": {},
  "legacyRoutes": [],
  "smoke": {
    "routes": ["/alpha"],
    "firstLoadBudget": { "gzip": 102400 },
  },
  "kase": {},
}
```

The manifest name and version must match; the manifest tracking product must
match sourceProduct. A product's base route and legacy claims may not overlap
another product or an existing reserved platform path. Derive smoke routes
from the product binding. A literal nested mount takes precedence over a
broader parameterized redirect. A redirect section can identify its own
product before registration, but cannot reserve another product's mount.
Legacy claims are reserved for review, not installed as redirects. The four alias fields are
explicit and never inferred as billing credentials. Do not put credentials
in any of these files. A service URL must be HTTP(S), without userinfo, query
or fragment; only an approved environment with a service URL enables a
product. Approval, environment allowlists and deployment belong to the
subsequent reviewed environment configuration.

```sh
od-app register --manifest ./open-design.json --platform /path/to/od-platform --check
```

The command validates both schemas, name/appId/path/package and alias
conflicts, manifest tier and navigation coverage, and checks the existing
generated file for drift. It runs the same package and artifact checks as
local composition on the built directory without mounting the product.
Shared dependency checks use the contracts and SDK versions from the
`--platform` checkout.
Its JSON output contains the before/after registry
fragments, apps dictionary and local composition inputs. It writes nothing
and does not submit a PR or contact a runtime. Missing pin integrity fails
even for a disabled product. A registration is a request, not a verified
artifact provenance claim.

Apply the reviewed data in the platform checkout as
`products/<name>/product.json` and the resulting
`compose/apps.generated.json`. To regenerate to a **separate** file and review
the diff:

```sh
od-app generate --platform /path/to/od-platform > /tmp/apps.generated.json
diff -u compose/apps.generated.json /tmp/apps.generated.json
# After review, copy the generated file into compose/ and check for drift:
od-app generate --platform /path/to/od-platform --check
```

The current legacy registries remain reserved and are not migrated by this
tool. Environment registry fragments and app identity mappings are reviewed
inputs only until T1-02 defines the final schema and deployment generation.

## Data-only local Compose

Build the actual product package once and retain its tarball. Copy the pinned
tarball into the platform checkout at `.compose/app-pins/<name>.tgz` (ignored
by git). The local compose entry point accepts only bundled delivery for
enabled local products. It verifies SHA-512 and the installed package/manifest
identity, then builds the existing B4 shell composition with the declared
packages, using the generated local registry. It never reads a production
registry or changes the existing Motion compose path.

```sh
docker compose -f deploy/compose.apps.yaml up --build
```

Start the product's local backend at its declared URL if it has one; the
seed can render without a backend through the degraded shell offer. The port
defaults to 8787 on loopback. The image uses the opt-in `OD_APP_COMPOSITION=1`
build argument; the normal image remains unchanged. No product-specific
code, Dockerfile entry, shell route, or Compose service is needed to add another
bundled app whose backend is reachable from the local network.

The packed scaffold test creates an alpha app, pins its actual tarball,
generates the registration in a temporary platform data root, runs positive
and negative checks, and builds an alpha-containing shell with the very same
composition command used by the image. Run `pnpm app-scaffold:pack --docker` to additionally build the local Compose image and verify its registry, startup graph and deep-link HTTP responses. No fixture is enabled in the checked-in
registry and no real deployment or npm publication is performed.

## Frontend-only PR preview

Use `od-app preview publish/status/revoke` only from the platform's trusted
control job; a normal product PR has no preview publication credentials.
See [PR frontend preview](pr-preview.md) for the signed artifact, control
endpoint and deployment contract. PRs that change backend behavior use an
Orbit Test App Lane instead.

## Game hosted candidate (local / Test / private staging)

Use the [Game manifest fixture](../packages/contracts/smoke/external-product/game.open-design.json)
as a starting point, not a registration. Replace its fixture version with the
actual package version and export `./App` and `./open-design.json`. The product
ID is `game`; `opengame` is its analytics alias, not a separate API or session
namespace. In a registration, use that alias only for `aliases.sourceProduct`
and choose a distinct appId. Review the actual required and optional capabilities with the owner.

The hosted entry receives `mount(el, ctx)`; use `ctx.basePath` as the router
basename (do not infer it from the API or analytics ID). The sample link only
demonstrates path construction; production routing remains in the product
router. See the
[packed mount example](../packages/contracts/smoke/external-product/types/game-mount.ts).
Use `productApiPrefix(manifest.name)` with `shellFetch` for same-origin
requests, independently of the current browser route. The gateway preserves
`/api/game` when forwarding (with any configured service URL path prefix);
the owner must verify the upstream mapping.
Keep the standalone entry and the product's service/data ownership.

Scope emitted CSS to `[data-od-product="game"]` and mount portals in a
container inside `el`. Do not emit document-wide at-rules (including
`@font-face`). Prefix keyframe names with `game-`. Use shell-approved fonts,
distinct resource names, versioned immutable assets and module-relative
URLs (not paths relative to the editor URL). Do not register a global
service worker, share raw web storage or install global DOM effects.
Release old subscriptions, requests, timers, portals and styles on unmount.

Run `pnpm contract:pack` here for the installed-package fixture, and
`od-app check --manifest open-design.json --tier L2` on the actual product.
The fixture checks the manifest, mount lifecycle, basename, request path and
CSS/analytics isolation. It does not establish actual upstream behavior,
asset delivery or real Game acceptance. Record real deep-link refreshes,
old-tab resource reads and neighboring Motion routes in the browser and
gateway matrix; see [consumer evidence](contract-index.md#verify-consumer-evidence-test-pilot).
Do not turn on a Game registry entry or claim new paths on the basis of this
fixture. Game's standalone phase-two launch is independent of platform readiness.
