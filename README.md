# od-platform

> [!WARNING]
> **Experimental.** This repository is an early pilot and is **not** the official OpenDesign
> entry point. The shell here is a temporary copy used to validate the platform contract with
> OpenMotion; APIs, packages and layout will change without notice. For the product, see
> [open-design](https://github.com/nexu-io/open-design).

The OpenDesign platform: shell, contracts, shell SDK, gateway and deployment config for
openX product apps. Product apps (Motion, Game, …) live in their own repositories.

Status: early pilot. The contract and the shell SDK (`packages/contracts`, `packages/shell-sdk`)
are pre-release, at `0.1.0-alpha.5`. The shell mounts products from the registry, with
placeholder capabilities and a minimal frame (B2a, [`docs/shell.md`](docs/shell.md)); the dev
runtime and the deployment config are still the B0 skeleton. See `AGENTS.md` for layout and
commands.

```sh
npm install --global pnpm@12.26.0  # the version `packageManager` in package.json names
pnpm install
pnpm check
```

Node 25 and later do not ship corepack, so pnpm is installed with npm, at the version
`packageManager` in `package.json` pins; when that pin changes, install the new version.

`pnpm check` runs verification, formatting checks and the build in order, then runs five groups
in parallel. Use `pnpm check:serial` on machines with limited CPU or memory. In CI, `pnpm check`
keeps the serial order.

The lint rules, the file size budget and the baseline ratchet
come from [od-harness](https://github.com/nexu-io/od-harness) (`@opendesignai/harness`), the
gates shared by the OpenDesign repositories; CI calls its reusable workflow, and the required
check is `harness-gates / harness-gates`. The repository adopted it with no baselines. Its own
rules and exemptions are in [`docs/harness.md`](docs/harness.md).

## Installing the packages

The contracts, shell SDK and dev runtime are published to the public npm registry.
Install the prerelease packages with the `alpha` dist-tag or pin their exact versions.
Releases use npm trusted publishing (OIDC) from CI. See
[`docs/contract.md`](docs/contract.md) for the contract itself and
[`docs/release.md`](docs/release.md) for the release process.

## License

Apache-2.0. The text is in [`LICENSE`](LICENSE); every package published from `packages/`
carries the same file.
