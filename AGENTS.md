# od-platform

The OpenDesign platform: the shell that hosts openX product apps, the contract and SDK
they build against, the gateway in front of product services, and deployment config.
Product code (Motion, Game, …) lives in each product's own repository, never here.

## Layout

| Path                     | What it owns                                                                       |
| ------------------------ | ---------------------------------------------------------------------------------- |
| `apps/shell`             | The shell SPA (Vite + React). Loads enabled products from the gateway registry.    |
| `apps/gateway`           | Hono gateway: `/healthz`, `/__od/registry`, `/api/<product>/*` → product service.  |
| `packages/contracts`     | Manifest, capability ids, registry types. The only thing products and shell share. |
| `packages/shell-sdk`     | What product apps import to use shell capabilities.                                |
| `packages/dev-runtime`   | Lets a product repo run inside a published shell locally (B6).                     |
| `registry/products.json` | Products known to this environment. A product without `serviceUrl` is disabled.    |
| `deploy/`                | Images and deployment config (B8).                                                 |

## Rules

- The shell never imports product source. Products arrive through the registry and the contract.
- Products never import shell source. They use `@open-design/shell-sdk` and `@open-design/contracts`.
- No file over 800 lines (tests and CSS: 1,500). Split instead of growing a file.
- Every `package.json` declares `"license": "Apache-2.0"`. Packages keep no LICENSE of their own;
  `pnpm pack` adds the root `LICENSE` to each tarball (`pnpm license:check`).
- Do not disable lint rules inline to get a change through; fix the code or raise it in review.

## Commands

Use pnpm (version pinned in `package.json`; run through corepack).

- `pnpm install` — install
- `pnpm dev` — shell dev server (start the gateway with `pnpm --filter @open-design/gateway dev`)
- `pnpm check` — everything CI runs: format, lint, size, build, API snapshot, typecheck, test,
  packed contract tests, license, knip
- `pnpm format` — fix formatting
- `pnpm api:update` — rewrite the API snapshots (`packages/*/api/`) after an intended, additive
  API change; it refuses changes that break the API on `origin/main` (see `docs/contract.md`)

Run `pnpm check` before you finish a change. CI runs the same steps in the `harness-gates` job.
