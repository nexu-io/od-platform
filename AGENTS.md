# od-platform

The OpenDesign platform: the shell that hosts openX product apps, the contract and SDK
they build against, the gateway in front of product services, and deployment config.
Product code (Motion, Game, …) lives in each product's own repository, never here.

## Layout

| Path                      | What it owns                                                                       |
| ------------------------- | ---------------------------------------------------------------------------------- |
| `apps/shell`              | The shell SPA (Vite + React). Loads enabled products from the gateway registry.    |
| `apps/gateway`            | Hono gateway: `/healthz`, `/__od/registry`, `/api/<product>/*` → product service.  |
| `packages/contracts`      | Manifest, capability ids, registry types. The only thing products and shell share. |
| `packages/shell-sdk`      | What product apps import to use shell capabilities.                                |
| `packages/dev-runtime`    | Lets a product repo run inside a published shell locally (B6).                     |
| `registry/products.json`  | Products known to this environment. A product without `serviceUrl` is disabled.    |
| `registry/redirects.json` | Old URLs and where they go now; the shell runs the table (`docs/shell.md`).        |
| `fixtures/`               | Test-only products for the browser tests. Private, never published.                |
| `e2e/`                    | Browser tests of the shell (Playwright).                                           |
| `deploy/`                 | Images and deployment config (B8).                                                 |

## Rules

- The shell never imports product source. Products arrive through the registry and the contract.
- Products never import shell source. They use `@opendesignai/shell-sdk` and
  `@opendesignai/contracts`.
- No file over 800 lines (tests and CSS: 1,500; `od-harness size`). Split instead of growing a file.
- Every `package.json` declares `"license": "Apache-2.0"`. Packages keep no LICENSE of their own;
  `pnpm pack` adds the root `LICENSE` to each tarball (`pnpm license:check`).
- Do not disable lint rules inline to get a change through; fix the code or raise it in review.
  Lint rejects every disable comment, and `pnpm lint:scope` rejects lint configuration outside
  the root `.oxlintrc.json` (nested configs, `.eslintignore`, tracked files that `.gitignore`
  matches).
  The lint rules, the size budget and the baseline ratchet come from od-harness
  (`@opendesignai/harness`); `.oxlintrc.json` extends its `base`, `platform-boundary` and
  `react-compiler` presets. There are no baselines (`oxlint-suppressions.json`,
  `.harness/size-baseline.json`) and none may be added. The repository's own rules and every
  exemption, with its reason, are in `docs/harness.md`; an exemption is an `overrides` entry
  plus a row there, approved by the platform owner.

## Commands

Use pnpm at the version `packageManager` in `package.json` pins, installed with
`npm install --global pnpm@<that version>` (Node 25 and later do not ship corepack).

- `pnpm install` — install
- `pnpm dev` — shell dev server (start the gateway with `pnpm --filter @opendesignai/gateway dev`)
- `pnpm e2e` — browser tests (after `pnpm build`; see `docs/shell.md`, browser tests); CI runs
  them in the `browser-tests` job
- `pnpm check` — everything CI runs: the od-harness gates (lint, file size budget, baseline
  ratchet against `origin/main`), then lint scope, format, build, API snapshot, typecheck, test,
  packed contract tests, license, knip
- `pnpm format` — fix formatting
- `pnpm api:update` — rewrite the API snapshots (`packages/*/api/`) after an intended, additive
  API change; it refuses changes that break the API on `origin/main` (see `docs/contract.md`)

Run `pnpm check` before you finish a change. CI runs the same steps through od-harness's reusable
workflow (`gates.yml@v1`); the required check is `harness-gates / harness-gates`.
