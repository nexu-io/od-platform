# Harness gates

The lint rules, the file size budget and the baseline ratchet come from
[od-harness](https://github.com/nexu-io/od-harness) (`@opendesignai/harness`), the gates shared
by the OpenDesign repositories. This page records what od-platform adds on top: its own rules,
the shell/product boundary and every exemption, each with its reason. The rules themselves are
documented in od-harness (`docs/rules/`, also in `node_modules/@opendesignai/harness/docs/`).

## What runs

- **CI** runs `od-harness verify --ci --base "$HARNESS_BASE_REF"` through the commit of
  `gates.yml` pinned in `.github/workflows/ci.yml`.
  `.harness/config.json` enables the incremental duplication and unused code gates, the agent
  instruction check, and checks that the generated hooks and instructions are up to date. The
  workflow then runs format, build, API snapshots and base comparison, typecheck, tests, packed
  contract tests, license, and knip. The required check is `harness-gates / harness-gates`.
- **Locally**, `pnpm verify` lints changed files and runs the harness gates against the merge
  base with `origin/main`. `pnpm check` runs the full CI suite, with `origin/main` as the
  ratchet base and its merge base as the API comparison base.

`HARNESS_BASE_REF` is the pull request's base commit, or the previous `main` commit on a push.
When there is none (a first push), gates.yml sets it to `HEAD` and the API base comparison is
skipped.

### Advisory pilot

For one week after adoption, review command timings and potential test masking in the
`harness-gates` job summary. Only `harness-history` adds `actions: read` for the history report.
Its failures do not block CI. Record confirmed issues with an issue link, owner and expiry in
`.harness/known-issues.json`. Review false positives before changing the pilot settings.

Local `pnpm check` times the existing parallel schedule and reads file durations from a temporary
JSON report from the same Vitest run. The initial reference uses three successful runs after a
warm-up on macOS arm64 with 15 available CPUs, Node 26.13.1 and pnpm 12.26.0. The total is wall
time. CI and other profiles need separate samples. See the
[baseline procedure](https://github.com/nexu-io/od-harness/blob/v0.7.0-alpha.4/docs/perf.md).

## No lint debt

od-platform adopted od-harness with no existing debt, so it has no `oxlint-suppressions.json` and
no `.harness/size-baseline.json`. Every violation fails the gate and is fixed in the change that
brings it, also when an od-harness upgrade or a change to `.oxlintrc.json` reports something new.
After adoption, `od-harness ratchet` rejects a new lint baseline even during an upgrade.
The size check derives allowances from the base commit and follows Git renames. Inline disable
comments are not a way out either: the repository rejects every one of them, for any rule
(`eslint-comments/no-restricted-disable` with `*`; the base preset alone covers only `od/*` and
`rules-of-hooks`), and the base preset reports every unused one as an error.

Nor is configuration outside `.oxlintrc.json`. Oxlint also loads nested config files, which
replace the root config for their subtree, reads `.eslintignore`, and skips every file that
`.gitignore` matches, tracked or not. The lint scope check in `pnpm verify` rejects nested
`.oxlintrc*`, `oxlint.config.*` and `.eslintignore` files in the working tree, and any tracked
file that an ignore rule matches. The root config alone decides what is linted.

## Lint configuration

`.oxlintrc.json` extends three od-harness presets, in this order: `base`, `platform-boundary`
and `react-compiler` (od-platform uses the React Compiler rules from the start). On top of them
the repository keeps these settings:

| Setting                                           | Why                                                                                                                                                                                                                                                       |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plugins`: `import`, `vitest`                     | The presets load `eslint`, `typescript`, `unicorn`, `oxc` and `react`. `import` is needed for the two `import/*` rules below and its correctness rules; `vitest` checks the test files (focused or disabled tests, `expect` misuse).                      |
| `categories.suspicious`: error                    | The presets turn on `correctness` only. The repository has passed `suspicious` since its first commit and keeps it.                                                                                                                                       |
| `react/react-in-jsx-scope`: off                   | Part of `suspicious`. The shell uses the automatic JSX runtime (`"jsx": "react-jsx"`), so React need not be in scope.                                                                                                                                     |
| `typescript/no-explicit-any`: error               | The contract and the SDK are the API products build against; `any` in them turns type checking off for every product. In no preset.                                                                                                                       |
| `no-console`, allowing `log`, `warn`, `error`     | Scripts and the gateway report through these three; other console methods (`debug`, `info`, `trace`, …) are leftover debugging. In no preset.                                                                                                             |
| `import/no-cycle`: error                          | Keeps the module graph acyclic, so modules and packages can be split and moved. In no preset.                                                                                                                                                             |
| `import/no-unassigned-import`, allowing `*.css`   | An import for its side effects only is allowed for stylesheets alone. In no preset.                                                                                                                                                                       |
| `eslint-comments/no-restricted-disable`: `*`      | No inline disable comment for any rule ([No lint debt](#no-lint-debt)). The base preset restricts only `od/*` and `rules-of-hooks`; a repository without baselines has no reason to allow the rest, and allowing it later would mean clearing them first. |
| `od/no-product-literal`: `products`               | Lists `opengame`, `openmotion`, `game` and `motion`. The default has only the full names, because in product code `game` and `motion` are ordinary words; on the platform the short ids are product identities (manifest `name`, `/api/<name>/`).         |
| `od/no-shell-imports-product`: `shell`, `product` | See [Shell and product boundary](#shell-and-product-boundary).                                                                                                                                                                                            |

Settings the presets cover were removed from `.oxlintrc.json`: `react/rules-of-hooks`,
`react/exhaustive-deps`, `categories.correctness` and the `typescript`, `react` and `unicorn`
plugins (all in `base`), and the `--report-unused-disable-directives` flag (`base` sets
`reportUnusedDisableDirectives` to error).

## Shell and product boundary

`od/no-shell-imports-product` reports a static `import` or `export … from` in a shell file whose
target is in a product directory. `import type` and dynamic `import()`, which is how the registry
loads a product, are not reported.

- `shell`: `apps/shell/`.
- `product`: `fixtures/` and `packages/contracts/smoke/external-product/`.

Product code lives in each product's own repository, so od-platform has no real product. Two
kinds of product code can be here, both only for tests:

- `packages/contracts/smoke/external-product/`, the product the packed contract tests mount.
- Fake products for the shell's browser tests, under `fixtures/<name>/` (listed in
  `docs/shell.md`, browser tests). They are private workspace packages, and the shell loads them
  by package name with a dynamic `import()` through `virtual:od-products`, which the rule does
  not report, by design. Each package name is in `aliases` (below).

The rule resolves relative paths and the `aliases` option, not package names, so `fixtures/`
alone covers relative imports only. The change that adds a fake product package also adds
`"<package name>": "fixtures/<name>/"` to `aliases`, for example
`"@opendesignai/fixture-product-alpha": "fixtures/product-alpha/"`. To check it, put a temporary
file in `apps/shell/src/` that statically imports the fake product once by relative path and once
by package name: `pnpm lint` must report both imports. Then delete the file.

## Exemptions

Each exemption is an `overrides` entry in `.oxlintrc.json` with a row here, added in the same
change and approved by the platform owner (CODEOWNERS). There are no inline exemptions.

| Files                                                                                        | Rule turned off             | Why                                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/contracts/src/product-binding.ts`                                                  | `od/no-api-path-literal`    | Defines `productApiPrefix()`, the one place the `/api/<name>` layout is written (contract §1.4). It is the helper the rule asks other code to call.                                                                                                                                                                                                                               |
| `packages/contracts/src/manifest.test.ts`, `packages/contracts/src/example-manifest.test.ts` | `od/no-api-path-literal`    | Contract tests. Their expected values pin the documented layout (`apiPrefix: "/api/motion"`), and their manifest fixtures carry the legacy `od.service.prefix` field. Building these strings with the helper would test the helper against itself.                                                                                                                                |
| `apps/gateway/src/**`                                                                        | `od/no-api-path-literal`    | The gateway is the server that defines the routes (`/api/:product/*`), and its tests request them.                                                                                                                                                                                                                                                                                |
| `apps/shell/vite.config.ts`                                                                  | `od/no-api-path-literal`    | The dev server's proxy table mirrors the gateway's routes (`/__od`, `/api`), so the shell in development talks to a gateway.                                                                                                                                                                                                                                                      |
| `apps/gateway/src/env.ts`, `apps/shell/env.ts`, `scripts/lib/env.ts`                         | `od/no-process-env`         | The env registries: the gateway's, the shell's Vite config (Node side; browser code reads no environment) and the repository scripts'. Each declares its variables with default and meaning; the rest of the code imports the values from them.                                                                                                                                   |
| `e2e/env.ts`                                                                                 | `od/no-process-env`         | The browser tests' env registry: `CI` and `OD_E2E_CHROME`, read by the Playwright config. It declares each with its default and meaning, like the registries above. The variables the tests set for the servers they start (`PORT`, `OD_COMPOSE`, …) are passed in the config, not read.                                                                                          |
| `packages/dev-runtime/src/gateway.test.ts`, `scripts/check-dev-runtime-pack.ts`              | `od/no-raw-fetch`           | HTTP tests of the embedded gateway and the external dev server. They exercise status codes, upstream request bodies, cookie scope, content types, and cache headers over HTTP.                                                                                                                                                                                                    |
| `packages/contracts/src/testing/fake-locales.ts`                                             | `od/no-cjk-literal`         | The fake host's default locale list. `LocaleOption.label` is the language's name in that language (`i18n@1`), so the Chinese entry is `简体中文`: data, not copy. The file holds this list only, so the exemption covers none of the fake host's code or messages.                                                                                                                |
| `packages/contracts/smoke/external-product/src/messages.js`                                  | `od/no-cjk-literal`         | The smoke product's i18n catalog. Each repository exempts its own catalogs (rule page); the product reads its copy from here by key instead of branching on the locale.                                                                                                                                                                                                           |
| `packages/shell-sdk/src/react/i18n.test.tsx`                                                 | `od/no-raw-storage`         | The test proves that the SDK's i18n provider never writes storage (contract §4). It reads the global `localStorage` to check that nothing was written there; going through a wrapper would hide what it checks.                                                                                                                                                                   |
| `apps/shell/src/bridge/chrome.ts`                                                            | `od/no-error-message-match` | A false positive. `chrome@1.setLeaveGuard` checks that `LeaveGuard.message`, the question the shell asks before the product is left, is a non-empty string (`guard.message !== ""`). The rule reads every `.message` member as error text; this one is copy the product passes in, and nothing branches on an error's wording. Drop the entry when od-harness stops reporting it. |

### Exact product tokens

`od/no-product-token` remains an error in every file below. Each override allows only the
listed string values in those files. Identifiers and other product strings remain checked.

| Files                                                                                                                   | Allowed strings                                                                                                                                                                     | Why                                                                                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/shell/src/desktop/host.ts`, `apps/shell/src/desktop/pr-preview.ts`, `apps/shell/src/styles/theme-before-paint.ts` | `__OPENMOTION_HOST__`                                                                                                                                                               | The native bridge injects this window property. Discovery, preview protection and the pre-paint preload check must agree on its name.                           |
| `apps/shell/src/session/pricing.ts`, `registry/campaign-schema.ts`                                                      | `openmotion_manage_subscription`                                                                                                                                                    | The campaign schema and default pricing attribution share the existing external entry source. Changing it would invalidate campaign data and split attribution. |
| `apps/shell/src/storage/legacy-preferences.ts`                                                                          | `openmotion.black-friday-banner.dismissed-on`, `openmotion:tracking:device_id`, `openmotion.auth.pending-draft.v1`, `openmotion.studio.drafts.v1`, `openmotion.auth.had-session.v1` | The migration adapter reads existing banner, device, draft and session keys from browser storage. Renaming them would strand saved data.                        |
| `apps/shell/src/ui/settings/motion-resources.ts`                                                                        | `https://github.com/nexu-io/openmotion`                                                                                                                                             | Settings links target the published repository, documentation, releases and issue tracker.                                                                      |
| `packages/dev-runtime/src/cli/register.ts`                                                                              | `openmotion`, `opengame`                                                                                                                                                            | Registration reserves both external IDs that predate the product dictionary to prevent collisions.                                                              |
| `scripts/check-app-scaffold.ts`                                                                                         | `openmotion`                                                                                                                                                                        | The scaffold smoke test independently verifies rejection of a reserved external ID.                                                                             |
| `scripts/lib/compat-baseline.ts`                                                                                        | `nexu-io/openmotion`                                                                                                                                                                | The compatibility check must reject pins from any other repository.                                                                                             |

## File size budget

`od-harness size` allows 800 lines for source and 1,500 for tests and CSS. The default scope
includes API snapshots (`packages/*/api/*.api.d.ts`) and skips the lockfile and JSON files.
Each entry's snapshot is split into the parts listed in `ENTRIES[].parts` of
`scripts/check-api.ts`. Add a part when an existing part nears the budget.

## Duplicated code

`od-harness clones` checks every JavaScript and TypeScript file that git does not ignore, tests
and fixtures included, except the API snapshots: `clones.ignore` in `.harness/config.json` lists
`packages/*/api/**`. `pnpm api:update` generates the snapshots from the packages' declarations,
so they repeat the source they describe.

## Unused code

`pnpm knip` runs knip twice, both times with `--include-subpath-exports` (a workspace package's
`exports` subpath that no other workspace imports is reported) and
`--treat-config-hints-as-errors` (a stale or redundant pattern in `knip.json` fails):

- the default run covers everything, tests and tooling included;
- `--production` covers only what ships, the `!` patterns in `knip.json`: the shell's and the
  gateway's source, the packages' `src/` without the test fixtures (`*.fixture.ts`) and the
  test products' entries. The Vite config and its plugins, `scripts/`, the browser tests and
  test files are left out, so an export that only a test uses is reported. Such an export is
  tagged `@internal` ("exported for its tests"), which the production run ignores; an export
  nothing uses is removed.

The test products' export subpaths are ignored in `ignoreIssues`. The shell loads them by
package name through the composition file (`virtual:od-products`), which knip cannot follow.
The external development runtime smoke test copies the alpha fixture's Vite config, which
imports both runtime entry points.

## Routing layer boundary (T1-03)

The root lint config runs `platform/routing-boundaries` from
[`.harness/routing-boundaries.mjs`](../.harness/routing-boundaries.mjs) in the harness lint gate.
Shell and gateway cannot import each other's implementation, including build configuration.
Registry modules cannot depend on apps. Shared settings URL rules and migration routing data
live in `registry/` and are bundled independently into each consumer.

Dev-runtime may reuse these exact gateway modules for its local middleware:

| Importer                              | Target                         | Reason                    |
| ------------------------------------- | ------------------------------ | ------------------------- |
| `packages/dev-runtime/src/gateway.ts` | `apps/gateway/src/app.ts`      | Local gateway middleware  |
| `packages/dev-runtime/src/gateway.ts` | `apps/gateway/src/registry.ts` | Registry validation       |
| `packages/dev-runtime/src/vite.ts`    | `apps/gateway/src/shell.ts`    | HTTP file service helpers |

Any other dev-runtime-to-gateway edge fails lint. This focused source check includes relative
paths, host workspace package specifiers, type imports, re-exports and literal dynamic imports.
Test/spec files are outside its production scope. The dev-runtime build's shell-offer dependency
belongs to T1-04; the wider resolved dependency graph, aliases and transitive reachability belong
to C-02. The lint rule is not a substitute for that graph.

## Published package boundary (FF-22)

Source imports from the SDK into registry are allowed only for these reviewed pure inputs:

| Module                       | Reason                                   |
| ---------------------------- | ---------------------------------------- |
| `registry/campaign-types.ts` | Shared campaign placement types          |
| `registry/release.ts`        | Release metadata names and digest format |

The existing routing-boundaries rule enforces this exact allowlist and rejects registry-to-app
imports. Neither published package may import app source, and contracts may not depend on
registry. The shell also cannot import the Node-only feature evaluation, scope, or tree
validation modules. Adding a pure SDK input requires platform owner review, including its dependencies
and side effects; other registry modules are not SDK entry points.

FF-22 in `verify.extra` builds contracts and shell-sdk (including their existing attw and publint
checks), packs both with the same `pnpm pack` used for publishing, and inspects the actual tarball
members. Literal parent-relative paths in the packaged text, including declarations, comments,
and source maps, must resolve to paths present inside the package. Internal relative references
remain allowed. The SDK build omits Rolldown's repository-relative module labels. Run
`node scripts/check-package-boundary.ts` to repeat the check on a clean checkout without a
prior build. This is a package isolation check, not a general dependency graph or an evaluator
of dynamically computed paths.

## Temporary changes (FF-10)

Register a short-lived patch, migration/expand step, waiver, or flag in
[`registry/temporary.json`](../registry/temporary.json) in the same PR. The executable schema
is [`registry/temporary-schema.ts`](../registry/temporary-schema.ts). Each item has a stable
`id`, `kind`, accountable `owner`, introduction PR (`introducedBy`) and UTC date
(`introducedOn`), exact repository-relative `files`, observable removal condition (`exit`),
and `removeBy`. The optional `replacedBy` identifies the durable solution. Default removal
is within 45 days of introduction; the UTC day named by `removeBy` is the first failing day.
Any later deadline requires a new `extensionReason` and platform CODEOWNER approval; changing
the original introduction date to extend a deadline is forbidden.

For new temporary source code, place a standalone comment `// @temporary <id>` (or the
equivalent comment syntax, e.g. `{/* @temporary <id> */}` in JSX) at the temporary block. The id must exist in the
registry and list that file. Configuration-only changes that cannot carry comments must list
the configuration file in the registry. Reviewers must identify unmarked temporary behavior,
validate the entry's actual scope, and check that deletion removes the temporary behavior
rather than only the registry entry. The gate does not infer intent from arbitrary code.
Permanent structural lint exemptions still follow the exemptions policy above; temporary
exemptions must also have a `waiver` entry.

CI runs all `verify.extra` commands regardless of `when`. FF-10 uses the resolved
`HARNESS_BASE_REF` from od-harness and Git's actual diff (base to checked-out HEAD in CI,
base to working tree locally, including deletions and unignored untracked files). CI rejects a dirty tracked checkout. No
PR-supplied path list is accepted. FF-10 checks changed entries, entries whose registered
files change, source markers in affected files, and override patterns affected by config
changes or deletions. A gate implementation change or initial registry adoption triggers
a full audit. A PR unrelated to temporary code reports `FF-10: not applicable` and succeeds,
even if another owner's unchanged item has expired. The status also appears in the CI step summary.
Missing CI base or unreadable inputs fail
rather than silently skipping the check.

Run `node scripts/check-temporary.ts --all` for the independent full inventory and expiry
audit; all remaining entries and lint overrides are checked even if nothing changed. The
[scheduled audit](../.github/workflows/temporary-audit.yml) runs the full check daily on main,
independent of PR gates. The owner reminder and the separate dependency-exception registry are
follow-up work, not part of the 45-day temporary registry. Keep schema changes compatible with
the base registry during a migration so FF-10 can still compare old and new entries.
